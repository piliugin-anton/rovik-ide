import { usePreparationFiles } from '../lib/preparationFiles';
import { isContextPath } from '../lib/contextMode';
// ToolCallBlock.tsx
//
// One collapsible row per tool invocation. The header is a single readable
// sentence ("Read src/App.tsx", "Searched for "foo" · 12 matches"); expanding
// it shows the call arguments and the result together.
import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { ChatMessage, ChatToolCall, ReviewCheck, ToolApproval, ToolMeta } from '../types';
import StaticCodeBlock from './StaticCodeBlock';
import EditDiffBlock from './EditDiffBlock';
import ContextEditView from './ContextEditView';
import QuestionCard from './QuestionCard';
import VerificationRecord from './VerificationRecord';
import AcceptanceRecord from './AcceptanceRecord';
import { StatusIcon } from './TodoPanel';
import { parseTodo } from '../lib/todo';
import { attachmentUrl, chatApi } from '../lib/chatApi';
import { extensionOf } from '../lib/language';
import { plural } from '../lib/textUtils';
import { describeToolCall } from '../lib/permissions';
import {
  contextEdit,
  contextWrite,
  describeChanges,
  formatTokens,
  isLiveContextPath,
  type ContextEdit,
} from '../lib/contextDoc';
import { APPROVE_AT, REJECT_AT, reviewChecks } from '../lib/aiApproval';
import {
  callFailed,
  callStatus,
  dirName,
  failedByText,
  isPartialWrite,
  lineArg,
  num,
  parseArgsLenient,
  planTitle,
  str,
  todoSummary,
  type Args,
  type CallStatus,
} from '../lib/toolArgs';
import { editCounts } from '../lib/toolGroups';
import { reviewAnswersSummary } from '../lib/changeReview';
import LineCounts from './LineCounts';
import {
  allow,
  decideRemaining,
  deny,
  hunkCounts,
  pendingApproval,
  pendingApprovalsOfTask,
  revealEdit,
  showRemoteEdit,
  type PendingApproval,
} from '../lib/approvals';
import {
  kindLabel,
  childOf,
  liveLabel,
  liveSubagent,
  liveWorkersOf,
  forgetLiveWorkers,
  modelLabel,
  reportBody,
  statusLabel,
  transcript,
  usageLabel,
  workLabel,
} from '../lib/subagents';
import { indexToolResults } from '../lib/toolResults';
import { stopRun } from '../lib/agentRuns';
import { createSubagentWork, ShowWorkButton } from './SubagentWork';

export interface ToolCallBlockProps {
  toolCall: ChatToolCall;
  /** The chat it's in: approvals and questions are its own. */
  dialogId: string | null;
  /** Content of the matching role:"tool" message, if it has arrived. */
  result?: ChatMessage;
  /** P5.8: an older call whose id a later call reused: live progress isn't its. */
  notLive?: boolean;
  /** True while the agent loop is still running (args streaming or tool executing). */
  running?: boolean;
  /** Live note while the call waits, e.g. for approval. */
  note?: string;
  /** An earlier `todo` snapshot: dimmed, "earlier update", never spinning. */
  superseded?: boolean;
  /** The latest `todo` snapshot with no run going and steps unfinished. */
  interrupted?: boolean;
  /** Opened at first (revealed from its line in the chat). */
  initiallyExpanded?: boolean;
}

/*
 * Full bodies of large results, loaded on expand. Small LRU: 20 bodies or
 * 2 MB, whichever fills first.
 */
const BODY_CACHE_ENTRIES = 20;
const BODY_CACHE_CHARS = 2_000_000;
const bodyCache = new Map<string, string>();

async function loadBody(messageId: string): Promise<string> {
  const cached = bodyCache.get(messageId);
  if (cached !== undefined) {
    bodyCache.delete(messageId);
    bodyCache.set(messageId, cached); // most recently used last
    return cached;
  }
  const body = await chatApi.getMessageBody(messageId);
  bodyCache.set(messageId, body);
  let size = [...bodyCache.values()].reduce((n, b) => n + b.length, 0);
  for (const [key, value] of bodyCache) {
    if (bodyCache.size <= BODY_CACHE_ENTRIES && size <= BODY_CACHE_CHARS) break;
    if (key === messageId) continue;
    bodyCache.delete(key);
    size -= value.length;
  }
  return body;
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

/** "https://docs.rs/tokio/latest/" → "docs.rs/tokio/latest" */
function shortUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const stripped = raw.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return stripped.length > 60 ? `${stripped.slice(0, 57)}…` : stripped;
}

interface Summary {
  /** Main sentence, e.g. "Read src/App.tsx". */
  title: string;
  /** Secondary, muted detail, e.g. "120 lines". */
  meta?: string;
  /** Lines added and removed (edits), shown green and red. */
  counts?: { added: number; removed: number };
}

/**
 * Header counts for a finished tool result, from its text: for a result
 * stored without meta (before the backend stored them with it), so the
 * header never needs the full body (which may only be loaded on expand).
 */
export function toolResultMeta(name: string, result: string): ToolMeta | undefined {
  if (failedByText(result)) return undefined;
  switch (name) {
    case 'read': {
      // By symbol: the header names the lines it found (read_symbol.rs).
      const found = result.match(/^\[Symbol read: .*?, lines (\d+)-(\d+) of /);
      return found
        ? { count: countLines(result), range: [Number(found[1]), Number(found[2])] }
        : { count: countLines(result) };
    }
    case 'list_dir':
      return { count: result.startsWith('(empty') ? 0 : countLines(result) };
    case 'search_code': {
      // First line: "12 matches in 3 files" (context lines aren't matches).
      if (result.trim() === 'No matches.') return { count: 0 };
      const count = Number(result.match(/^(\d+) match/)?.[1]);
      return Number.isFinite(count) ? { count } : { count: countLines(result) };
    }
    case 'neighbours':
    case 'callers':
    case 'outline':
    case 'diagnostics':
      return { count: result.split('\n').filter((line) => line.startsWith('- ')).length };
    case 'web_search':
      return { count: result.split('\n').filter((line) => /^\d+\. /.test(line)).length };
    case 'bash':
      return commandMetaFromText(result);
    // A command it read or stopped; its list has no meta.
    case 'background':
      return result.startsWith('$ ') ? commandMetaFromText(result) : undefined;
    case 'write': {
      // A whole-file write: "wrote 120 bytes to a.ts (+3 -1 lines)", on the
      // first line: a syntax check may follow it (V04).
      const changes = result.match(/\(\+(\d+) -(\d+) lines\)$/m);
      return changes ? { added: Number(changes[1]), removed: Number(changes[2]) } : undefined;
    }
    case 'browse_url': {
      const pageTitle = result.match(/^# (.+)$/m)?.[1];
      return pageTitle && pageTitle !== '(untitled)' ? { pageTitle } : {};
    }
    default:
      return undefined;
  }
}

/**
 * A command's result stored without meta (agent_run/tools.rs:
 * `format_command_output`, `format_background`), as its tool block reads
 * it from its second and third lines: its exit code (null when it didn't
 * exit on its own, or still runs), its id while it runs in the background,
 * and a long wait for a CPU slot. A result stored since says these in its
 * meta (agent_run's `CommandEnd`), right for a command of several lines too.
 */
function commandMetaFromText(result: string): ToolMeta {
  const lines = result.split('\n');
  const status = lines[1] ?? '';
  const code = status.match(/^exit code (-?\d+)/)?.[1];
  const background = status.match(/^running in the background as ([^,]+),/)?.[1];
  // Third line: a long wait for a CPU slot (src-tauri/src/workload).
  const waited = lines[2]?.startsWith('Waited ') ? lines[2].replace(/\.$/, '') : undefined;
  return {
    exitCode: code !== undefined ? Number(code) : null,
    ...(background ? { background } : {}),
    ...(waited ? { waited } : {}),
  };
}

/** write on the agent's context file (CLM mode), block by block. */
function contextChange(name: string, args: Args): ContextEdit | undefined {
  if (name !== 'write' || !isLiveContextPath(str(args.path))) return undefined;
  const content = str(args.content);
  if (content === undefined) return undefined;
  if (isPartialWrite(name, args)) {
    const oldText = str(args.old_text);
    return oldText !== undefined ? contextEdit(oldText, content) : undefined;
  }
  return contextWrite(content);
}

function describeContextChange(name: string, args: Args, status: CallStatus): Summary {
  const active = status === 'running';
  const whole = !isPartialWrite(name, args);
  const title = whole
    ? `${active ? 'Rewriting' : 'Rewrote'} its context`
    : `${active ? 'Editing' : 'Edited'} its context`;
  const change = active ? undefined : contextChange(name, args);
  if (!change) return { title };
  const delta = change.tokensAfter - change.tokensBefore;
  const size = whole
    ? formatTokens(change.tokensAfter)
    : delta < 0
      ? `${formatTokens(delta)} freed`
      : delta > 0
        ? `${formatTokens(delta)} added`
        : undefined;
  return { title, meta: [describeChanges(change.changes), size].filter(Boolean).join(' · ') };
}

function describe(name: string, args: Args, status: CallStatus, meta?: ToolMeta): Summary {
  const active = status === 'running';
  const failed = status === 'error';
  const path = str(args.path);
  const count = failed ? undefined : meta?.count;

  if (name === 'write' && isLiveContextPath(path)) {
    return describeContextChange(name, args, status);
  }

  switch (name) {
    case 'read': {
      const start = num(args.start_line);
      const end = num(args.end_line);
      const symbol = str(args.symbol)?.trim();
      const found = meta?.range;
      const range =
        start !== undefined || end !== undefined
          ? `lines ${start ?? 1}–${end ?? 'end'}`
          : found
            ? `lines ${found[0]}–${found[1]}`
            : undefined;
      const title = symbol
        ? `${active ? 'Reading' : 'Read'} ${symbol} in ${path ?? 'file'}`
        : `${active ? 'Reading' : 'Read'} ${path ?? 'file'}`;
      if (count === undefined) return { title, meta: range };
      const lines = plural(count, 'line');
      return { title, meta: range ? `${range}, ${lines}` : lines };
    }

    case 'submit_plan': {
      const plan = str(args.plan) ?? meta?.plan;
      const title = planTitle(plan);
      const edits = !str(args.plan) && Array.isArray(args.edits) ? args.edits.length : 0;
      const info = title ?? (plan ? plural(countLines(plan), 'line') : undefined);
      return {
        title: active ? 'Saving the plan' : 'Saved the plan',
        meta: edits ? [info, `(${plural(edits, 'edit')})`].filter(Boolean).join(' ') : info,
      };
    }

    case 'todo':
      return { title: 'Checklist', meta: todoSummary(args) };

    // A connector's (ConnectorSpec.chatCall).
    case 'skill': {
      const skill = str(args.skill)?.trim();
      return { title: `${active ? 'Using' : 'Used'} skill${skill ? ` ${skill}` : ''}` };
    }

    case 'answer_review':
      return {
        title: active ? 'Answering the review' : 'Answered the review',
        meta: reviewAnswersSummary(args),
      };

    case 'write': {
      const content = str(args.content);
      if (!isPartialWrite(name, args)) {
        const title = `${active ? 'Writing' : 'Wrote'} ${path ?? 'file'}`;
        if (content === undefined) return { title };
        const lines = plural(countLines(content), 'line');
        // Against the file before, as the result counted them (older results didn't).
        const counts =
          !active && meta?.added !== undefined
            ? { added: meta.added, removed: meta.removed ?? 0 }
            : undefined;
        return { title, meta: active ? `${lines} so far` : lines, counts };
      }
      const title = `${active ? 'Editing' : 'Edited'} ${path ?? 'file'}`;
      const start = lineArg(args.start_line);
      const end = lineArg(args.end_line) ?? start;
      const range = start !== undefined ? `only lines ${start}–${end}` : undefined;
      // The same line diff as the expanded view (EditDiffBlock), once the
      // arguments are complete: an edited line counts as one removed and one added.
      const counts = active ? undefined : editCounts([{ args }]);
      return { title, meta: range, counts };
    }

    case 'bash': {
      const command = str(args.command);
      const shown = command && command.length > 60 ? `${command.slice(0, 57)}…` : command;
      const what = shown ? `\`${shown}\`` : 'a command';
      const title =
        args.background === true
          ? `${active ? 'Starting' : 'Started'} ${what} in the background`
          : `${active ? 'Running' : 'Ran'} ${what}`;
      if (failed || meta?.exitCode === undefined) return { title };
      const outcome = meta.background
        ? `running as ${meta.background}`
        : meta.exitCode === null
          ? 'killed'
          : meta.exitCode === 0
            ? 'ok'
            : `exit ${meta.exitCode}`;
      const waited = meta.waited
        ? `${meta.waited.charAt(0).toLowerCase()}${meta.waited.slice(1)}`
        : '';
      return { title, meta: waited ? `${outcome} · ${waited}` : outcome };
    }

    case 'background': {
      const id = str(args.id) ?? 'a background task';
      const title =
        args.action === 'stop'
          ? `${active ? 'Stopping' : 'Stopped'} ${id}`
          : args.action === 'output'
            ? `${active ? 'Reading' : 'Read'} what ${id} printed`
            : `${active ? 'Listing' : 'Listed'} the background tasks`;
      if (failed || meta?.exitCode === undefined) return { title };
      const state = meta.background
        ? 'running'
        : meta.exitCode === null
          ? args.action === 'stop'
            ? undefined
            : 'stopped'
          : `ended, exit ${meta.exitCode}`;
      return { title, meta: state };
    }

    case 'list_dir': {
      const title = `${active ? 'Listing' : 'Listed'} ${dirName(path, meta?.dir)}`;
      if (count === undefined) return { title };
      return { title, meta: count === 0 ? 'empty' : plural(count, 'entry', 'entries') };
    }

    case 'search_code': {
      const query = str(args.query);
      const glob = str(args.path_glob);
      const title =
        `${active ? 'Searching' : 'Searched'} for ${query ? `"${query}"` : 'text'}` +
        (glob ? ` in ${glob}` : '');
      if (count === undefined) return { title };
      return { title, meta: count === 0 ? 'no matches' : plural(count, 'match', 'matches') };
    }

    case 'neighbours': {
      const title = `${active ? 'Mapping' : 'Mapped'} neighbours of ${path ?? 'file'}`;
      if (count === undefined) return { title };
      return { title, meta: count === 0 ? 'no links' : plural(count, 'file', 'files') };
    }

    case 'callers': {
      const symbol = str(args.symbol);
      const title = `${active ? 'Finding' : 'Found'} callers of ${symbol ? `"${symbol}"` : 'symbol'}`;
      if (count === undefined) return { title };
      return { title, meta: count === 0 ? 'no uses' : plural(count, 'file', 'files') };
    }

    case 'outline': {
      const title = `${active ? 'Outlining' : 'Outlined'} ${path ?? 'file'}`;
      if (count === undefined) return { title };
      return {
        title,
        meta: count === 0 ? 'no declarations' : plural(count, 'declaration', 'declarations'),
      };
    }

    case 'diagnostics': {
      const symbol = str(args.path);
      const title = symbol
        ? `${active ? 'Checking' : 'Checked'} ${symbol}`
        : `${active ? 'Summarizing' : 'Summarized'} diagnostics`;
      if (count === undefined) return { title };
      return { title, meta: count === 0 ? 'clean' : plural(count, 'problem', 'problems') };
    }

    case 'web_search': {
      const query = str(args.query);
      const title = `${active ? 'Searching' : 'Searched'} the web for ${query ? `"${query}"` : '…'}`;
      if (count === undefined) return { title };
      return { title, meta: count ? plural(count, 'result') : 'no results' };
    }

    case 'browse_url': {
      const url = shortUrl(str(args.url));
      const title = `${active ? 'Opening' : 'Read'} ${url ?? 'page'}`;
      return { title, meta: !failed && meta?.pageTitle ? meta.pageTitle.slice(0, 40) : undefined };
    }

    // The server's tool (docs/design/mcp-plan.md, Q05).
    case 'mcp': {
      const tool = str(args.tool)?.trim() || 'an MCP tool';
      if (args.describe === true)
        return { title: `${active ? 'Reading about' : 'Read about'} ${tool}` };
      return { title: `${active ? 'Calling' : 'Called'} ${tool}` };
    }

    case 'restore_context': {
      const revision = str(args.revision) ?? num(args.revision)?.toString();
      const what =
        revision?.trim().toLowerCase() === 'stored'
          ? 'the stored chat'
          : revision
            ? `revision ${revision}`
            : 'an earlier context';
      return { title: `${active ? 'Restoring' : 'Restored'} its context to ${what}` };
    }

    case 'browser_screenshot': {
      const url = shortUrl(str(args.url));
      return {
        title: `${active ? 'Taking' : 'Took'} a screenshot of ${url ?? 'the current page'}`,
      };
    }

    default:
      return { title: `${active ? 'Calling' : 'Called'} ${name || 'tool'}` };
  }
}

function prettyArgs(raw: string, omit: string[] = []): string {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const key of omit) delete parsed[key];
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

function ChevronIcon() {
  return (
    <svg class="tool-call-chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M6 3.5 10.5 8 6 12.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

/** One check's score as a bar, with the reject and approve thresholds marked. */
function CheckRow(props: { check: ReviewCheck }) {
  const percent = () => Math.round(props.check.score * 100);
  const level = () =>
    props.check.score >= APPROVE_AT ? 'pass' : props.check.score <= REJECT_AT ? 'fail' : 'unsure';
  return (
    <li class={level()}>
      <span class="tool-call-approval-check">{props.check.label}</span>
      <span class="tool-call-approval-bar" aria-hidden="true">
        <span class="tool-call-approval-fill" style={{ width: `${percent()}%` }} />
        <span class="tool-call-approval-tick" style={{ left: `${REJECT_AT * 100}%` }} />
        <span class="tool-call-approval-tick" style={{ left: `${APPROVE_AT * 100}%` }} />
      </span>
      <span class="tool-call-approval-score">{percent()}%</span>
    </li>
  );
}

/**
 * Who decided and why. A typed reviewer's scores show as bars, folded
 * into one line when every check passed; a text reviewer's reason shows
 * as written.
 */
function ApprovalDetails(props: { approval: ToolApproval }) {
  const checks = () => (props.approval.by === 'ai' ? reviewChecks(props.approval) : undefined);
  const allPassed = () => checks()?.every((c) => c.score >= APPROVE_AT) ?? false;
  const [open, setOpen] = createSignal(false);
  const shown = () => open() || !allPassed();
  return (
    <div class="tool-call-approval" classList={{ rejected: !props.approval.approved }}>
      <div class="tool-call-approval-verdict">
        <span class="tool-call-approval-mark" aria-hidden="true">
          {props.approval.approved ? '✓' : '✕'}
        </span>
        {props.approval.approved ? 'Approved' : 'Rejected'}
        {props.approval.by === 'ai' ? ' by AI reviewer' : ' by you'}
        <Show when={allPassed()}>
          <button
            class="tool-call-approval-toggle"
            aria-expanded={open()}
            onClick={() => setOpen(!open())}
          >
            {checks()!.length === 1 ? '1 check passed' : `${checks()!.length} checks passed`}
            <span aria-hidden="true">{open() ? ' ▾' : ' ▸'}</span>
          </button>
        </Show>
      </div>
      <Show when={props.approval.by === 'ai' && props.approval.model}>
        <div class="tool-call-approval-model" title={props.approval.model}>
          {props.approval.model}
        </div>
      </Show>
      <Show
        when={checks()}
        fallback={
          <Show when={props.approval.reason}>
            <div class="tool-call-approval-reason">{props.approval.reason}</div>
          </Show>
        }
      >
        {(list) => (
          <Show when={shown()}>
            <ul class="tool-call-approval-checks">
              <For each={list()}>{(c) => <CheckRow check={c} />}</For>
            </ul>
          </Show>
        )}
      </Show>
    </div>
  );
}

/**
 * The request for the user's decision, under the tool call's header. File
 * edits are reviewed change by change in the editor; this offers the
 * shortcuts.
 */
export function ApprovalBar(props: { request: PendingApproval }) {
  const dialogId = () => props.request.dialogId;
  const id = () => props.request.toolCallId;
  const counts = () => (props.request.edit ? hunkCounts(props.request.edit) : null);

  const status = () => {
    if (props.request.remoteEdit)
      return 'Waiting for your approval · a change to the server’s file';
    const c = counts();
    if (!c) return 'Waiting for your approval';
    if (c.pending === c.total) {
      return `Waiting for your review · ${plural(c.total, 'change')}`;
    }
    return `${c.pending} of ${c.total} left · ${c.accepted} accepted · ${c.rejected} rejected`;
  };

  return (
    <div class="tool-approval" role="group" aria-label="Approval">
      <div class="tool-approval-status">
        <span class="tool-approval-dot" aria-hidden="true" />
        {status()}
      </div>
      <Show when={props.request.note}>
        <div class="tool-approval-note">{props.request.note}</div>
      </Show>
      <Show when={props.request.command}>
        {(command) => <pre class="tool-approval-command">{command()}</pre>}
      </Show>
      <div class="tool-approval-actions">
        <Show when={props.request.remoteEdit}>
          <button
            class="tool-approval-button"
            onClick={() => showRemoteEdit(dialogId(), id())}
            title="Compare the file before and after the change"
          >
            Show the change
          </button>
        </Show>
        <Show
          when={props.request.edit}
          fallback={
            <>
              <button class="tool-approval-button primary" onClick={() => allow(dialogId(), id())}>
                Allow
              </button>
              <button class="tool-approval-button" onClick={() => deny(dialogId(), id())}>
                Deny
              </button>
            </>
          }
        >
          <button
            class="tool-approval-button primary"
            onClick={() => revealEdit(dialogId(), id(), true)}
            title="Open the file with the changes highlighted"
          >
            Review in editor
          </button>
          <button
            class="tool-approval-button"
            onClick={() => decideRemaining(dialogId(), id(), 'accepted')}
            title="Accept every remaining change"
          >
            Accept all
          </button>
          <button
            class="tool-approval-button danger"
            onClick={() => decideRemaining(dialogId(), id(), 'rejected')}
            title="Reject every remaining change"
          >
            Reject all
          </button>
        </Show>
      </div>
    </div>
  );
}

/** A shortened goal for a header line. */
function shortGoal(goal: string | undefined): string {
  const line = (goal ?? '').trim().split('\n')[0];
  return line.length > 80 ? `${line.slice(0, 77)}…` : line;
}

/**
 * A subagent's work: its chat's tool calls and replies, loaded when the
 * block asks for it and followed live from then on (lib/subagents.ts). A
 * Thorough task's candidate (T05) runs the checks and the acceptance check
 * in its chat: their records show as they do in a chat, without the
 * chat's buttons, live while they run.
 */
export function SubagentTranscript(props: { childDialogId: string; running: boolean }) {
  const t = () => transcript(props.childDialogId);
  // P5.8: by the call itself, as a child's calls can reuse ids across replies.
  const toolIndex = createMemo(() => indexToolResults(t()?.messages ?? []));
  const shown = () =>
    (t()?.messages ?? []).filter(
      (m) =>
        m.role === 'assistant' &&
        (m.toolCalls?.length ||
          m.content.trim() ||
          m.error ||
          m.meta?.verification ||
          m.meta?.acceptance)
    );
  /** A record is live while the run is and it's the chat's newest row, as in a chat. */
  const live = (m: ChatMessage) => {
    const all = t()?.messages ?? [];
    return props.running && all[all.length - 1]?.id === m.id;
  };
  return (
    <div class="subagent-transcript">
      <Show when={!t()?.loading} fallback={<div class="tool-call-pending">Loading…</div>}>
        <Show when={!t()?.error} fallback={<div class="tool-call-pending">{t()?.error}</div>}>
          <For each={shown()} fallback={<div class="tool-call-pending">Nothing yet</div>}>
            {(m) => (
              <>
                <Show when={m.content.trim() || m.error}>
                  <pre class="tool-call-pre subagent-reply">{m.error ?? m.content}</pre>
                </Show>
                <For each={m.toolCalls ?? []}>
                  {(call) => (
                    <ToolCallBlock
                      toolCall={call}
                      dialogId={props.childDialogId}
                      result={toolIndex().results.get(call)}
                      running={props.running}
                    />
                  )}
                </For>
                <Show when={m.meta?.verification}>
                  {(v) => (
                    <VerificationRecord
                      meta={v()}
                      dialogId={props.childDialogId}
                      recordId={m.id}
                      latest={false}
                      live={live(m)}
                    />
                  )}
                </Show>
                <Show when={m.meta?.acceptance}>
                  {(a) => (
                    <AcceptanceRecord
                      meta={a()}
                      dialogId={props.childDialogId}
                      recordId={m.id}
                      live={live(m)}
                    />
                  )}
                </Show>
              </>
            )}
          </For>
        </Show>
      </Show>
    </div>
  );
}

/**
 * A `task` call: a subagent at work for the lead. Live progress while it
 * runs (with its own approvals and a Stop for it alone), then its report;
 * its work opens on demand.
 */
function TaskBlock(props: ToolCallBlockProps) {
  const args = createMemo(() => parseArgsLenient(props.toolCall.arguments));
  const live = () => (props.notLive ? undefined : liveSubagent(props.dialogId, props.toolCall.id));
  const done = () => props.result?.meta?.subagent;
  /** A parallel group (kind "workers"): its workers, joined. */
  const group = () => props.result?.meta?.group;
  const childId = () =>
    done()?.childDialogId ?? live()?.childDialogId ?? childOf(props.dialogId, props.toolCall.id);
  const kind = () => done()?.kind ?? live()?.kind ?? str(args().kind);
  /** A parallel group's workers while they run (round 3). */
  const workers = () => (props.notLive ? [] : liveWorkersOf(props.dialogId, props.toolCall.id));
  const working = () =>
    !props.result &&
    !!props.running &&
    (live() ? !live()!.status : workers().some((w) => !w.live.status));
  const refused = () => !!props.result && !done() && !group();
  // Shown until the call has its result, whatever is known of the subagent:
  // after a reload its run may wait on one with nothing else seen (P1.5).
  const approvals = () =>
    props.result || !props.dialogId
      ? []
      : pendingApprovalsOfTask(props.dialogId, props.toolCall.id, childId());
  const [expanded, setExpanded] = createSignal(!!props.initiallyExpanded);

  const meta = () => {
    const g = group();
    if (g) {
      const landed = g.workers.filter((w) => (w.landed?.length ?? 0) > 0).length;
      return [`${g.workers.length} workers`, `${landed} landed`, g.conflict ? 'a conflict' : '']
        .filter(Boolean)
        .join(' · ');
    }
    const d = done();
    if (d) {
      const model = modelLabel(d.model, d.modelsTried);
      return [statusLabel(d.status), workLabel(d.toolCalls, d.ms), usageLabel(d.usage), model]
        .filter(Boolean)
        .join(' · ');
    }
    if (refused()) return 'not started';
    const l = live();
    if (l && working()) return liveLabel(l);
    const ws = workers();
    if (ws.length > 0 && working()) {
      const calls = ws.reduce((n, w) => n + w.live.toolCalls, 0);
      const doing = ws.map((w) => w.live.currentTool).filter(Boolean);
      return [`${ws.length} workers`, workLabel(calls), doing.length ? doing.join(', ') : '']
        .filter(Boolean)
        .join(' · ');
    }
    return props.running ? 'starting…' : 'not run';
  };

  // P5.9: the store keeps neither a finished subagent's live entry (a
  // group's: each worker's, under "<call>#<label>") nor a transcript once
  // no block shows it.
  const work = createSubagentWork({
    dialogId: () => props.dialogId,
    toolCallId: () => props.toolCall.id,
    childId,
    finishedChildId: () => done()?.childDialogId,
    alsoForget: () => {
      if (group()) forgetLiveWorkers(props.dialogId, props.toolCall.id);
    },
  });

  const paths = () =>
    Array.isArray(args().paths)
      ? (args().paths as unknown[]).filter((p) => typeof p === 'string')
      : [];

  return (
    <div
      class="tool-call subagent-block"
      classList={{
        expanded: expanded(),
        awaiting: approvals().length > 0,
        running: working(),
        error: refused() || done()?.status === 'failed',
      }}
    >
      <button
        type="button"
        class="tool-call-header"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded()}
        title={str(args().goal)}
      >
        <ChevronIcon />
        <span class="subagent-kind">{kindLabel(kind())}</span>
        <span class="tool-call-title">
          {str(args().continue) ? 'Follow-up: ' : ''}
          {str(args().group)
            ? `Group “${str(args().group)}”`
            : shortGoal(str(args().goal) ?? live()?.goal)}
        </span>
        <Show when={meta()}>
          <span class="tool-call-meta">{meta()}</span>
        </Show>
        <Show when={working() && approvals().length === 0}>
          <span class="tool-call-spinner" aria-label="Running" />
        </Show>
      </button>
      <Show when={working() && childId()}>
        <div class="subagent-actions">
          <button
            class="link-button"
            title="Stop this subagent only; the agent goes on with what it found"
            onClick={() => void stopRun(childId()!)}
          >
            Stop this {kindLabel(kind()).toLowerCase()}
          </button>
        </div>
      </Show>
      <Show when={working() && !childId() && workers().length > 0}>
        <div class="subagent-actions">
          <For each={workers().filter((w) => !w.live.status)}>
            {(w) => (
              <button
                class="link-button"
                title="Stop this worker only; the group goes on with the others"
                onClick={() => void stopRun(w.live.childDialogId)}
              >
                Stop worker {w.label}
              </button>
            )}
          </For>
        </div>
      </Show>

      <For each={approvals()}>{(r) => <ApprovalBar request={r} />}</For>

      <Show when={expanded()}>
        <div class="tool-call-body" tabIndex={0}>
          <section class="tool-call-section">
            <div class="tool-call-label">Task</div>
            <pre class="tool-call-pre">{str(args().goal) ?? ''}</pre>
            <Show when={str(args().context)}>
              {(context) => <pre class="tool-call-pre subagent-context">{context()}</pre>}
            </Show>
            <Show when={paths().length > 0}>
              <div class="subagent-paths">Look first at: {paths().join(', ')}</div>
            </Show>
          </section>
          <Show when={!group() && workers().length > 0}>
            <section class="tool-call-section">
              <div class="tool-call-label">Workers</div>
              <ul class="subagent-group">
                <For each={workers()}>
                  {(w) => (
                    <li>
                      {w.label}: {w.live.status ?? (w.live.currentTool || 'working')} ·{' '}
                      {workLabel(w.live.toolCalls)} · {w.live.model}
                    </li>
                  )}
                </For>
              </ul>
            </section>
          </Show>
          <Show when={group()}>
            {(g) => (
              <section class="tool-call-section">
                <div class="tool-call-label">Workers</div>
                <ul class="subagent-group">
                  <For each={g().workers}>
                    {(w) => (
                      <li>
                        Step {w.step} ({w.label}): {w.status}
                        {w.landed?.length ? ` · landed ${w.landed.join(', ')}` : ''}
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            )}
          </Show>
          <section class="tool-call-section">
            <div class="tool-call-label">Report</div>
            <Show
              when={props.result}
              fallback={<div class="tool-call-pending">{working() ? 'Working…' : 'No report'}</div>}
            >
              {(r) => <pre class="tool-call-pre">{reportBody(r().content)}</pre>}
            </Show>
          </section>
          <Show when={childId()}>
            <section class="tool-call-section">
              <ShowWorkButton work={work} />
              <Show when={work.shown()}>
                <SubagentTranscript childDialogId={childId()!} running={working()} />
              </Show>
            </section>
          </Show>
        </div>
      </Show>
    </div>
  );
}

export default function ToolCallBlock(props: ToolCallBlockProps) {
  const preparation = usePreparationFiles();
  // A subagent's work has its own block.
  if (props.toolCall.name === 'task') return <TaskBlock {...props} />;
  // The agent's questions have their own card, always open.
  if (props.toolCall.name === 'ask_user') {
    return (
      <QuestionCard
        dialogId={props.dialogId}
        toolCall={props.toolCall}
        result={props.result}
        running={props.running}
      />
    );
  }
  const request = () =>
    props.dialogId ? pendingApproval(props.dialogId, props.toolCall.id) : undefined;

  const [expanded, setExpanded] = createSignal(!!props.initiallyExpanded);

  const args = createMemo(() => parseArgsLenient(props.toolCall.arguments));

  const status = createMemo(() => callStatus(props.result, props.running, props.superseded));

  // Stored counts; computed from the text only for results that predate them.
  const resultMeta = createMemo(() => {
    const r = props.result;
    if (!r) return undefined;
    return r.meta ?? (r.bodyExternal ? undefined : toolResultMeta(props.toolCall.name, r.content));
  });

  // A call with no result that isn't running never ran (e.g. the app was
  // closed while it waited for approval): say so instead of a past tense.
  const summary = createMemo(() =>
    status() === 'idle' && !request()
      ? { title: describeToolCall(props.toolCall.name, props.toolCall.arguments), meta: 'not run' }
      : describe(props.toolCall.name, args(), status(), resultMeta())
  );

  // A large result arrives as a preview; the full text loads on expand.
  const [fullBody] = createResource(
    () => (expanded() && props.result?.bodyExternal ? props.result.id : null),
    loadBody
  );
  const resultText = () =>
    props.result?.bodyExternal ? (fullBody() ?? undefined) : props.result?.content;

  const approval = () => props.result?.meta?.approval;

  const meta = () => {
    if (request()) return undefined;
    if (status() === 'running' && props.note) return props.note;
    const a = approval();
    if (a && !a.approved) return a.by === 'ai' ? 'rejected by AI' : 'denied';
    const base = status() === 'error' ? 'failed' : summary().meta;
    const by = a?.by === 'ai' ? 'approved by AI' : undefined;
    const parts = [base, by].filter(Boolean);
    // Earlier checklist snapshots read as history, not live state.
    if (props.superseded && props.toolCall.name === 'todo') parts.push('earlier update');
    return parts.join(' · ') || undefined;
  };

  const language = () => {
    const path = str(args().path);
    return path ? extensionOf(path) : undefined;
  };

  // write's `content` is shown as a highlighted code block (or, with
  // old_text, as a diff) instead of an escaped JSON string, so drop it from
  // the argument dump.
  /** write of a whole file. */
  const isWrite = () => props.toolCall.name === 'write' && !isPartialWrite('write', args());
  /** write with old_text: one quoted piece of the file replaced. */
  const isEdit = () => isPartialWrite(props.toolCall.name, args());
  const isRead = () => props.toolCall.name === 'read';
  /** The change, when this edits or rewrites the agent's context file. */
  const contextChangeOf = createMemo(() =>
    status() === 'running' ? undefined : contextChange(props.toolCall.name, args())
  );
  const isContextFile = () => (isWrite() || isEdit()) && isLiveContextPath(str(args().path));
  /*
   * "Open in editor" on any code a file tool shows (read, write, edit) opens
   * that file in the editor, never an inline editor in the message. The line
   * to center: the range the tool worked on, else where the edit landed
   * (a partial write's result names it), else the top.
   */
  /** Partial write: the file line where the edit landed, from its result. */
  const editLandedLine = (): number | undefined => {
    if (!isEdit()) return undefined;
    const landed = Number(resultText()?.match(/(?:replaced|removed) lines? (\d+)/)?.[1]);
    return Number.isFinite(landed) && landed >= 1 ? landed : undefined;
  };

  /** Where to open the file: a known line, else code to find in it. */
  /** Where the call points in the file: a line, or text to find there. */
  const openTarget = (): { line: number } | { snippet: string } | undefined => {
    const a = args();
    const start = lineArg(a.start_line) ?? resultMeta()?.range?.[0];
    if (start !== undefined) return { line: start };
    if (isEdit()) {
      const landed = editLandedLine();
      if (landed !== undefined) return { line: landed };
      // Not applied (yet): the text it replaces is still in the file.
      const oldText = str(a.old_text);
      const failedOrPending = !props.result || callFailed(props.result);
      const snippet = failedOrPending ? oldText : str(a.content) || oldText;
      if (snippet) return { snippet };
    }
    return undefined;
  };
  const openFile = () => {
    const path = str(args().path);
    if (!path) return;
    // A file the agent wrote: as its chat has it when that isn't the
    // project's file yet, else with its changes marked, centered on the
    // first one unless the call says where.
    const written = (isWrite() || isEdit()) && !isContextFile();
    preparation.open({
      path,
      focus: true,
      at: openTarget() ?? (written ? 'first-change' : undefined),
      ...(written || isContextPath(path) ? { dialogId: props.dialogId } : {}),
    });
  };

  // Code arguments are shown highlighted below, not as escaped JSON strings.
  const callText = () =>
    prettyArgs(
      props.toolCall.arguments,
      isContextFile()
        ? ['path', 'content', 'old_text']
        : isWrite()
          ? ['content']
          : isEdit()
            ? ['old_text', 'content']
            : props.toolCall.name === 'todo'
              ? ['items']
              : props.toolCall.name === 'submit_plan'
                ? ['plan']
                : []
    );
  const hasCallText = () => {
    const t = callText().trim();
    return t !== '' && t !== '{}';
  };

  return (
    <div
      class="tool-call"
      classList={{
        expanded: expanded(),
        awaiting: !!request(),
        running: status() === 'running',
        error: status() === 'error' || approval()?.approved === false,
        'not-run': status() === 'idle' && !request(),
        superseded: !!props.superseded,
        interrupted: !!props.interrupted,
      }}
    >
      <button
        type="button"
        class="tool-call-header"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded()}
        title={summary().title}
      >
        <ChevronIcon />
        <span class="tool-call-title">{summary().title}</span>
        <Show when={meta()}>
          <span class="tool-call-meta">{meta()}</span>
        </Show>
        <Show when={!request() && status() !== 'error' && summary().counts}>
          {(counts) => <LineCounts counts={counts()} />}
        </Show>
        <Show when={status() === 'running' && !request() && !props.superseded}>
          <span class="tool-call-spinner" aria-label="Running" />
        </Show>
      </button>

      <Show when={request()}>{(r) => <ApprovalBar request={r()} />}</Show>

      <Show when={expanded()}>
        <div class="tool-call-body" tabIndex={0}>
          <section class="tool-call-section">
            <Show when={!isContextFile() || hasCallText()}>
              <div class="tool-call-label">Call</div>
            </Show>
            <Show when={hasCallText()}>
              <pre class="tool-call-pre">{callText()}</pre>
            </Show>
            <Show when={isContextFile()}>
              <div class="tool-call-label">Change</div>
              <Show when={contextChangeOf()} fallback={<div class="tool-call-pending">…</div>}>
                {(change) => (
                  <ContextEditView
                    edit={change()}
                    oldText={isEdit() ? str(args().old_text) : undefined}
                    newText={str(args().content) ?? ''}
                  />
                )}
              </Show>
            </Show>
            <Show when={!isContextFile() && isWrite() && str(args().content) !== undefined}>
              <StaticCodeBlock
                code={str(args().content)!}
                language={language()}
                onOpenInEditor={openFile}
              />
            </Show>
            <Show
              when={
                props.toolCall.name === 'submit_plan' &&
                (str(args().plan) ?? props.result?.meta?.plan)
              }
            >
              {(plan) => <StaticCodeBlock code={plan()} language="markdown" />}
            </Show>
            <Show when={props.toolCall.name === 'todo'}>
              <ol class="todo-list tool-todo-list">
                <For each={parseTodo(args())}>
                  {(item) => (
                    <li class={`todo-item ${item.status}`}>
                      <StatusIcon
                        status={item.status}
                        paused={props.interrupted}
                        stale={props.superseded}
                      />
                      <span class="todo-item-text">
                        <span class="todo-item-title">{item.title}</span>
                        <Show when={item.note}>
                          <span class="todo-item-note">{item.note}</span>
                        </Show>
                      </span>
                    </li>
                  )}
                </For>
              </ol>
            </Show>
            <Show when={!isContextFile() && isEdit() && str(args().old_text) !== undefined}>
              <div class="tool-call-label">Change</div>
              <Show
                when={str(args().content) !== undefined}
                fallback={<div class="tool-call-pending">…</div>}
              >
                <EditDiffBlock
                  oldText={str(args().old_text)!}
                  newText={str(args().content)!}
                  language={language()}
                  startLine={editLandedLine()}
                  onOpenInEditor={openFile}
                />
              </Show>
            </Show>
          </section>

          <Show when={approval()}>
            {(a) => (
              <section class="tool-call-section">
                <div class="tool-call-label">Approval</div>
                <ApprovalDetails approval={a()} />
              </section>
            )}
          </Show>

          <section class="tool-call-section">
            <div class="tool-call-label">Result</div>
            <Show
              when={props.result !== undefined}
              fallback={
                <div class="tool-call-pending">
                  {status() === 'running' ? 'Waiting for result…' : 'No result'}
                </div>
              }
            >
              <Show
                when={resultText() !== undefined}
                fallback={
                  <div class="tool-call-pending">
                    {fullBody.error ? 'Could not load the result' : 'Loading…'}
                  </div>
                }
              >
                <Show
                  when={isRead() && status() === 'done'}
                  fallback={<pre class="tool-call-pre">{resultText()}</pre>}
                >
                  <StaticCodeBlock
                    code={resultText()!}
                    language={language()}
                    onOpenInEditor={openFile}
                  />
                </Show>
              </Show>
              <For each={props.result?.attachments ?? []}>
                {(id) => (
                  <img class="tool-call-image" src={attachmentUrl(id)} alt="Browser screenshot" />
                )}
              </For>
            </Show>
          </section>
        </div>
      </Show>
    </div>
  );
}
