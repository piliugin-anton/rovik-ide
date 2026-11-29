// Component test: a connector's reply in the chat shows one line of what
// it's doing, the chat's own: before its harness has said anything,
// "Starting Claude Code…"; then the run's status, as for any reply. Its
// steps show as Rovik's tool calls do, with no line of the connector's
// own. Run with: npm test
import { container } from '../test/dom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import MessageList from './MessageList';
import { preparationPrompt } from '../lib/planPreparation';
import { setEditorOpener, type OpenInEditor } from '../lib/openInEditor';
import { chatApi } from '../lib/chatApi';
import type { ChatMessage } from '../types';

(window as any).__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 0 };

const noop = async () => 0;
function list(
  messages: ChatMessage[],
  connectorTitle?: string,
  starting = false,
  { hasOlder = false, quietPreparation }: { hasOlder?: boolean; quietPreparation?: string } = {}
) {
  const root = container();
  const [rows, setRows] = createSignal(messages);
  const [isStarting, setStarting] = createSignal(starting);
  const [hasNewer, setHasNewer] = createSignal(false);
  const dispose = render(
    () => (
      <MessageList
        dialogId="d1"
        projectRoot="/project"
        quietPreparation={quietPreparation}
        chat={{
          messages: rows(),
          hasOlder,
          hasNewer: hasNewer(),
          loadingOlder: false,
          lastUsed: 0,
        }}
        sending={true}
        starting={isStarting()}
        connectorTitle={connectorTitle}
        focusMessageId={null}
        onLoadOlder={noop}
        onLoadNewer={noop}
        onReloadLatest={async () => {}}
        onRetry={() => {}}
        onContinue={() => {}}
        onContinueRun={() => {}}
        onRunChecks={() => {}}
        onOpenProjectChecks={() => {}}
      />
    ),
    root
  );
  return { root, dispose, setRows, setStarting, setHasNewer };
}

const user: ChatMessage = { id: 'u1', role: 'user', content: 'Add a test', finalized: true };
const working = (root: HTMLElement) =>
  [...root.querySelectorAll('[role="status"]')].map((e) => e.textContent);

test('a verifier build failure has its own notice and keeps the build log behind Details', () => {
  const error = [
    'Preparing the verification environment failed: RUN cargo metadata',
    '#14 81.62 error: failed to get `quick-xml` as a dependency',
    '#14 81.62 [6] Could not resolve hostname (Could not resolve host: index.crates.io)',
    '#14 ERROR: process did not complete successfully: exit code: 101',
  ].join('\n');
  const request: ChatMessage = {
    id: 'prep',
    role: 'user',
    content: preparationPrompt('plan.md'),
    meta: { verifiedPreparation: 'p1', planPath: 'plan.md' },
    error,
    failed: true,
  };
  const { root, dispose } = list([user, request]);
  try {
    const notice = root.querySelector('[aria-label="Chat error"]');
    assert.ok(notice);
    assert.equal(notice.closest('.chat-message'), null);
    assert.match(notice.textContent!, /could not resolve index\.crates\.io/i);
    assert.doesNotMatch(root.textContent!, /cargo metadata|quick-xml|Prepare verification for/);
    assert.deepEqual(
      [...root.querySelectorAll('.chat-message.user')].map((el) => el.textContent?.trimEnd()),
      [user.content]
    );
    const details = notice.querySelector<HTMLButtonElement>('button[aria-expanded]');
    assert.ok(details);
    details.click();
    assert.equal(details.getAttribute('aria-expanded'), 'true');
    assert.equal(notice.querySelector('pre')?.textContent, error);
    details.click();
    assert.equal(notice.querySelector('pre'), null);
  } finally {
    dispose();
  }
});

test('only the current tool step spins, including when interrupted calls are folded together', () => {
  const call = (id: string): ChatMessage => ({
    id,
    role: 'assistant',
    content: '',
    finalized: true,
    toolCalls: [{ id, name: 'prepare_verified_plan', arguments: '{}' }],
  });
  const model = list([user, call('old'), call('current')]);
  try {
    const group = model.root.querySelector('.tool-group');
    assert.ok(group);
    assert.match(group.textContent!, /1 not run/);
    model.setStarting(true);
    assert.equal(model.root.querySelectorAll('.message-tools .tool-call-spinner').length, 0);
    model.setStarting(false);
    model.setHasNewer(true);
    assert.equal(model.root.querySelectorAll('.message-tools .tool-call-spinner').length, 0);
  } finally {
    model.dispose();
  }
});

test('an API chat shows progress during preparation and hands over to the reply', () => {
  const model = list([user], undefined, true);
  try {
    assert.deepEqual(working(model.root), ['Roviking…']);
    model.setRows([
      user,
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        pending: true,
        status: { text: 'Waiting for a response' },
      },
    ]);
    assert.deepEqual(working(model.root), ['Waiting for a response']);
    model.setStarting(false);
    assert.deepEqual(working(model.root), ['Waiting for a response']);
  } finally {
    model.dispose();
  }
});

test('startup progress disappears when starting fails and stays off older pages', () => {
  const model = list([user], undefined, true);
  try {
    model.setHasNewer(true);
    assert.deepEqual(working(model.root), []);
    model.setHasNewer(false);
    assert.deepEqual(working(model.root), ['Roviking…']);
    model.setStarting(false);
    assert.deepEqual(working(model.root), []);
  } finally {
    model.dispose();
  }
});

test('a connector shows its startup label during preparation', () => {
  const model = list([user], 'Codex', true);
  try {
    assert.deepEqual(working(model.root), ['Starting Codex…']);
  } finally {
    model.dispose();
  }
});

test('a connector’s reply not started yet says the connector is starting', () => {
  const reply: ChatMessage = { id: 'a1', role: 'assistant', content: '', pending: true };
  const { root, dispose } = list([user, reply], 'Claude Code');
  assert.deepEqual(working(root), ['Starting Claude Code…']);
  dispose();
  // A model's reply: the IDE's own word.
  const model = list([user, reply]);
  assert.deepEqual(working(model.root), ['Roviking…']);
  model.dispose();
});

test('once the harness has started, the run’s status is the chat’s own line', () => {
  const reply: ChatMessage = {
    id: 'a1',
    role: 'assistant',
    content: '',
    pending: true,
    status: { text: 'Still waiting for a response' },
    meta: { connector: { kind: 'claude-code', model: 'claude-sonnet-5', steps: [] } },
  };
  const { root, dispose } = list([user, reply], 'Claude Code');
  assert.deepEqual(working(root), ['Still waiting for a response']);
  dispose();
  // Text arriving, then a pause: still one line.
  const writing = list(
    [user, { ...reply, content: 'Added a test that', status: { text: 'Still generating' } }],
    'Claude Code'
  );
  assert.deepEqual(working(writing.root), ['Still generating']);
  writing.dispose();
  // Its steps so far, then a pause: they show as Rovik's calls do, the status after them.
  const stepped = list(
    [
      user,
      {
        ...reply,
        status: { text: 'Stopping' },
        meta: {
          connector: {
            kind: 'claude-code',
            steps: [
              { id: 't1', name: 'Read', input: { file_path: 'a.rs' }, result: 'x', ok: true },
            ],
          },
        },
      },
    ],
    'Claude Code'
  );
  assert.deepEqual(working(stepped.root), ['Stopping']);
  assert.match(stepped.root.querySelector('.tool-group-header')?.textContent ?? '', /Read/);
  stepped.dispose();
});

test('a connector’s text shows in its place among its steps, as it went', () => {
  const reply: ChatMessage = {
    id: 'a1',
    role: 'assistant',
    content: 'I’ll read a.txt first.\n\nI’ll read b.txt next.\n\nThey say alpha and beta.',
    finalized: true,
    meta: {
      connector: {
        kind: 'claude-code',
        steps: [
          { id: 't1', name: 'Read', input: { file_path: 'a.txt' }, result: 'a', ok: true, at: 22 },
          { id: 't2', name: 'Read', input: { file_path: 'b.txt' }, result: 'b', ok: true, at: 45 },
        ],
      },
    },
  };
  const { root, dispose } = list([user, reply], 'Claude Code');
  // Its words and its steps' lines, top to bottom.
  const words = (e: Element) => {
    const found: string[] = [];
    const walk = (node: Node) => {
      if (node.nodeType === 3) found.push(node.textContent?.trim() ?? '');
      node.childNodes.forEach(walk);
    };
    walk(e);
    return found.filter(Boolean).join(' ');
  };
  try {
    assert.deepEqual(
      [...root.querySelectorAll('.chat-message.assistant, .tool-group-header')].map(words),
      [
        'I’ll read a.txt first.',
        'Read a.txt',
        'I’ll read b.txt next.',
        'Read b.txt',
        'They say alpha and beta.',
      ]
    );
  } finally {
    dispose();
  }
});

test('a failed reply that ran nothing shows the error alone', () => {
  const failed: ChatMessage = {
    id: 'a1',
    role: 'assistant',
    content: '',
    finalized: true,
    error: 'Claude Code isn’t signed in.',
    meta: { connector: { kind: 'claude-code', steps: [] } },
  };
  const { root, dispose } = list([user, failed], 'Claude Code');
  assert.equal(root.querySelector('.tool-group'), null);
  assert.match(root.textContent ?? '', /isn’t signed in/);
  dispose();
});

test('a failed user-authored request keeps its text separate from the system error', () => {
  const { root, dispose } = list([{ ...user, failed: true, error: 'The connection closed.' }]);
  try {
    assert.equal(root.querySelector('.chat-message.user')?.textContent?.trimEnd(), user.content);
    const notice = root.querySelector('[aria-label="Chat error"]');
    assert.match(notice?.textContent ?? '', /The connection closed/);
    assert.equal(notice!.closest('.chat-message'), null);
    assert.equal(notice!.querySelector('button'), null);
  } finally {
    dispose();
  }
});

test('an active preparation edit keeps its diff and its own result as hidden calls arrive', () => {
  const edit = {
    id: 'call-1',
    name: 'write',
    arguments: JSON.stringify({
      path: '.rovik-preparation/submission.json',
      old_text: 'old',
      content: 'new',
    }),
  };
  const read = { id: 'call-2', name: 'read', arguments: JSON.stringify({ path: 'template.json' }) };
  const history: ChatMessage[] = [
    { ...user, meta: { verifiedPreparation: 'prep' } },
    { id: 'edit', role: 'assistant', content: '', toolCalls: [read, edit] },
  ];
  const { root, setRows, dispose } = list(history, undefined, false, { quietPreparation: 'prep' });
  try {
    const toggle = root.querySelector<HTMLButtonElement>('.tool-group-toggle');
    assert.ok(toggle);
    assert.equal(toggle.textContent?.trim(), 'Editing');
    assert.equal(root.querySelector('.tool-group-file')?.textContent, 'submission.json');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    toggle.click();

    const inspect: ChatMessage = {
      id: 'inspect',
      role: 'assistant',
      content: '',
      toolCalls: [{ ...read, id: edit.id }],
    };
    const inspected: ChatMessage = {
      id: 'inspected',
      role: 'tool',
      tool_call_id: edit.id,
      content: 'Private template',
    };
    setRows([...history, inspect, inspected]);
    assert.equal(root.querySelector('.tool-group-meta')?.textContent, 'not run');
    assert.equal(root.querySelector('.tool-call-spinner'), null);

    const result: ChatMessage = {
      id: 'failed',
      role: 'tool',
      tool_call_id: edit.id,
      content: 'Error: old text missing',
      meta: { outcome: 'failed' },
    };
    setRows([...history, result, inspect, inspected]);
    assert.equal(root.querySelector('.tool-group-toggle'), toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(root.querySelector('.tool-group-meta.error')?.textContent, '1 failed');
    assert.match(root.textContent!, /old text missing/);
    assert.doesNotMatch(root.textContent!, /Private template|template\.json/);
  } finally {
    dispose();
  }
});

test('a preparation write after a question with the same call id and a later ordinary read both appear', () => {
  const question = {
    id: 'call-1',
    name: 'ask_user',
    arguments: JSON.stringify({ question: 'Which runtime?' }),
  };
  const messages: ChatMessage[] = [
    { ...user, meta: { verifiedPreparation: 'prep' } },
    { id: 'ask', role: 'assistant', content: '', toolCalls: [question] },
    { id: 'answer', role: 'tool', content: 'Use Node', tool_call_id: question.id },
    {
      id: 'write',
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: question.id,
          name: 'write',
          arguments: '{"path":".rovik-preparation/test.mjs","content":"test()"}',
        },
      ],
    },
    { id: 'written', role: 'tool', content: 'Wrote test', tool_call_id: question.id },
    { id: 'next', role: 'user', content: 'Check the sources' },
    {
      id: 'read',
      role: 'assistant',
      content: '',
      toolCalls: [{ id: question.id, name: 'read', arguments: '{"path":"src/main.ts"}' }],
    },
    { id: 'source', role: 'tool', content: 'Source text', tool_call_id: question.id },
  ];
  const { root, dispose } = list(messages, undefined, false, { quietPreparation: 'prep' });
  try {
    root.querySelector<HTMLButtonElement>('.tool-group-toggle')!.click();
    assert.match(root.querySelector('.question-card')?.textContent ?? '', /Use Node/);
    assert.match(root.textContent!, /Which runtime\?/);
    assert.deepEqual(
      [...root.querySelectorAll('.tool-group-file')].map((file) => file.textContent),
      ['test.mjs', 'main.ts']
    );
  } finally {
    dispose();
  }
});

test('historical Markdown and file-tool links open the draft from the owning preparation, including an earlier page', async () => {
  const before = (window as any).__TAURI_INTERNALS__.invoke;
  const getMessages = chatApi.getMessages;
  const opened: OpenInEditor[] = [];
  const requests: string[] = [];
  const path = '.rovik-preparation/submission.json';
  const request = (id: string): ChatMessage => ({
    id,
    role: 'user',
    content: 'Continue',
    meta: { verifiedPreparation: id, planPath: 'plan.md' },
  });
  chatApi.getMessages = async (dialog, seq) => {
    assert.equal(dialog, 'd1');
    assert.equal(seq, 12);
    return { messages: [request('old')], hasOlder: false, hasNewer: false };
  };
  (window as any).__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
    if (cmd !== 'polyglot_harness') return before(cmd, args);
    assert.equal(args.dialogId, 'd1');
    assert.equal(args.root, '/project');
    assert.equal(args.request.dialogId, 'd1');
    assert.equal(args.request.action, 'readPreparationFile');
    assert.equal(args.request.path, path);
    requests.push(args.request.preparationId);
    return 'Draft for ' + args.request.preparationId;
  };
  setEditorOpener(async (req) => {
    opened.push(req);
  });
  const { root, dispose } = list(
    [
      {
        id: 'old-message',
        seq: 12,
        role: 'assistant',
        content: 'See [earlier draft](' + path + '#L3).',
      },
      request('new'),
      {
        id: 'write',
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'tc',
            name: 'write',
            arguments: JSON.stringify({ path: 'C:/private/host/' + path, content: 'new text' }),
          },
        ],
      },
      { id: 'result', role: 'tool', content: 'done', tool_call_id: 'tc' },
    ],
    undefined,
    false,
    { hasOlder: true, quietPreparation: 'new' }
  );
  try {
    root.querySelector<HTMLAnchorElement>('a')!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.querySelector<HTMLButtonElement>('.tool-group-file')!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(requests, ['old', 'new']);
    assert.deepEqual(
      opened.map((entry) => typeof entry.marks === 'object' && entry.marks.compare.after),
      ['Draft for old', 'Draft for new']
    );
    assert.notEqual(opened[0].path, opened[1].path);
    assert.deepEqual(opened[0].at, { line: 3 });
  } finally {
    dispose();
    setEditorOpener(null);
    chatApi.getMessages = getMessages;
    (window as any).__TAURI_INTERNALS__.invoke = before;
  }
});
