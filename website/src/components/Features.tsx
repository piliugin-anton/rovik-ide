import { For, type Component, type JSX } from 'solid-js';
import { REPO_URL } from '../site';
import {
  ChecksIcon,
  CodeIcon,
  FeatherIcon,
  FolderTreeIcon,
  KeyIcon,
  MergeIcon,
  PlaneIcon,
  ServerIcon,
  SlidersIcon,
  TerminalIcon,
  UsersIcon,
} from './icons';

interface Feature {
  icon: Component<{ size?: number }>;
  title: string;
  text: string;
  wide?: boolean;
  extra?: () => JSX.Element;
}

// Autopilot's stages, as the strip above the message box shows them
// (Thorough adds its own between Checks and Acceptance).
const STAGES = [
  'Plan',
  'Plan review',
  'Tests',
  'Implement',
  'Change review',
  'Checks',
  'Acceptance',
  'Deliver',
];

const AGENT: Feature[] = [
  {
    icon: PlaneIcon,
    title: 'Autopilot',
    wide: true,
    text: 'Autopilot turns one request into acceptance criteria, a reviewed plan, tests and an implementation. It reviews and verifies the change, then delivers a report with its decisions and any unresolved questions. Pick Balanced or Thorough effort.',
    extra: () => (
      <ol class="stages" aria-label="Autopilot's stages">
        <For each={STAGES}>{(stage) => <li>{stage}</li>}</For>
      </ol>
    ),
  },
  {
    icon: ChecksIcon,
    title: 'Checked before it lands',
    text: 'Enable type checking, lint, tests and builds for each project. Rovik sends failures back to the agent, flags weakened tests, and can reuse successful results when you opt in and the check inputs stay the same.',
  },
  {
    icon: MergeIcon,
    title: 'Isolated parallel chats',
    text: 'With isolated chats, each run works on its own copy of your changes. Rovik merges the result into the project, shows conflicts for you to resolve, and lets you undo a landing.',
  },
  {
    icon: SlidersIcon,
    title: 'You stay in control',
    text: 'Choose the commands the agent may run and what needs your approval. Edits show as diffs you accept or reject change by change, and a second model can approve the routine ones.',
  },
  {
    icon: KeyIcon,
    title: 'Models and coding harnesses',
    text: 'Use OpenAI-compatible APIs or Anthropic’s native API, run a local model in Ollama or LM Studio, or connect Claude Code or Codex where the chat runs.',
  },
  {
    icon: UsersIcon,
    title: 'Subagents',
    text: 'Scouts explore the code, an independent test writer works from the requirements, and reviewers inspect plans and changes. Step workers can implement groups of independent plan steps in parallel in isolated chats.',
  },
  {
    icon: CodeIcon,
    title: 'Saved plans',
    text: 'Use Plan mode to explore the project and write a plan. Start implementation from the saved plan and follow its status back to the chat doing the work.',
  },
  {
    icon: FolderTreeIcon,
    title: 'Long-term project memory',
    text: 'Rovik recalls relevant prior work and evidence across chats. Search, edit or delete records in Settings → Long-term memory, or turn memory off for a project.',
  },
  {
    icon: UsersIcon,
    title: 'Team project memory',
    text: 'Your GitHub or GitLab account works across projects. Connect it in Settings → Repository accounts, then link a project to your team’s self-hosted hub and choose which facts and procedures to share.',
    extra: () => (
      <a class="text-link" href={`${REPO_URL}#team-project-memory`}>
        Set up team project memory
      </a>
    ),
  },
  {
    icon: ServerIcon,
    title: 'Cloud hosts and memory sync',
    text: 'Move a chat to your Linux host over SSH and keep it running while your laptop sleeps. Open a remote terminal or preview a forwarded dev server in an editor tab. Project memories sync both ways and catch up after reconnecting. Older Rovik daemons need an upgrade.',
    extra: () => (
      <a class="text-link" href={`${REPO_URL}#cloud-project-memory`}>
        How cloud memory sync works
      </a>
    ),
  },
  {
    icon: SlidersIcon,
    title: 'MCP servers',
    text: 'Connect local commands or remote MCP servers in Settings, or approve servers from a project’s .mcp.json. Tool calls follow your approval settings.',
  },
];

const EDITOR: Feature[] = [
  {
    icon: FeatherIcon,
    title: 'Native and light',
    text: 'Built with Tauri and Rust on your system’s web view. On Linux, macOS and Windows, a shared backend keeps active chats running when all editor windows close. Reopen Rovik to reattach.',
  },
  {
    icon: CodeIcon,
    title: 'Monaco and IntelliSense',
    text: 'Get project-wide JavaScript and TypeScript IntelliSense, Rust support through rust-analyzer, and a rendered Markdown preview beside your source.',
  },
  {
    icon: TerminalIcon,
    title: 'Terminal, search and Git',
    text: 'Use your own shell and search projects with ripgrep. The Git panel resolves conflicts side by side and uploads tracked LFS objects before pushing. LFS workflows require Git and Git LFS.',
  },
  {
    icon: FolderTreeIcon,
    title: 'Fast on big projects',
    text: 'The file tree renders visible rows as you scroll and follows changes on disk. Files opened from the tree show editable source. Open changes from Git to review a diff.',
  },
];

function Card(props: { feature: Feature }) {
  const Icon = props.feature.icon;
  return (
    <li class="card" classList={{ 'card-wide': props.feature.wide }}>
      <span class="card-icon">
        <Icon size={20} />
      </span>
      <h3>{props.feature.title}</h3>
      <p>{props.feature.text}</p>
      {props.feature.extra?.()}
    </li>
  );
}

export default function Features() {
  return (
    <>
      <section class="section" id="features">
        <div class="container">
          <header class="section-head">
            <p class="eyebrow">The agent</p>
            <h2>Hand off the task, keep the control</h2>
            <p class="section-lead">
              The agent works in your project the way you would: it reads the code, makes the
              change, runs the checks and tells you what it did.
            </p>
          </header>
          <ul class="cards cards-agent">
            <For each={AGENT}>{(feature) => <Card feature={feature} />}</For>
          </ul>
        </div>
      </section>
      <section class="section section-tight">
        <div class="container">
          <header class="section-head">
            <p class="eyebrow">The editor</p>
            <h2>A fast editor underneath</h2>
            <p class="section-lead">
              Everything you need to read, write and ship code, in a native app that stays quick.
            </p>
          </header>
          <ul class="cards cards-editor">
            <For each={EDITOR}>{(feature) => <Card feature={feature} />}</For>
          </ul>
        </div>
      </section>
    </>
  );
}
