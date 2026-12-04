import type {
  AgentInfo,
  FormInfo,
  ModelInfo,
  PermissionRequest,
  SessionInfo,
  SessionStatus,
  TokenUsageInfo,
} from '@opencode/client';

/** Terminal dimensions in character cells. */
export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/** CardputerZero 320x170 hardware target (~40 cols x 13 rows at 7x9 font). */
export const DEFAULT_TERMINAL_SIZE: TerminalSize = {
  cols: 40,
  rows: 13,
};

/** Top-level UI screens. */
export type UiView = 'sessions' | 'chat';

/** Server/stream connection lifecycle for the status indicator. */
export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

/** Execution state of a tool call shown inline or on the tool status line. */
export type ToolExecutionStatus = 'streaming' | 'running' | 'completed' | 'error';

export interface ChatToolCall {
  readonly id: string;
  readonly name: string;
  readonly status: ToolExecutionStatus;
  readonly detail?: string;
  readonly error?: string;
}

export type ChatPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'reasoning'; readonly text: string }
  | { readonly type: 'tool'; readonly tool: ChatToolCall };

export type ChatMessageRole = 'user' | 'assistant' | 'system' | 'error';

export interface ChatMessage {
  readonly id: string;
  readonly role: ChatMessageRole;
  readonly text: string;
  readonly parts?: readonly ChatPart[];
  readonly streaming?: boolean;
  readonly createdAt?: number;
}

export interface PromptInputState {
  readonly text: string;
  readonly cursor: number;
}

export interface SessionListItem {
  readonly session: SessionInfo;
  readonly active?: boolean;
  readonly running?: boolean;
  readonly pendingPermissions?: number;
  /** What the session waits on: a permission (tool name) or a form question. */
  readonly pendingKind?: 'permission' | 'form';
  /** Tool/action awaiting approval, or the form title. */
  readonly pendingLabel?: string;
  /** Running tool summary (e.g. `edit src/client.ts`). */
  readonly runningDetail?: string;
  /** Known message count (only for sessions whose history is loaded). */
  readonly messageCount?: number;
}

export interface SessionsViewState {
  readonly profileName: string;
  readonly profileTarget?: string;
  readonly items: readonly SessionListItem[];
  readonly selectedIndex: number;
  readonly scrollOffset: number;
  readonly loading?: boolean;
  readonly error?: string;
  /** Working directory shown in the header line. */
  readonly directory?: string;
  /** Active title filter text (items are already filtered). */
  readonly filter?: string;
  /** True while `/` filter input has focus. */
  readonly filtering?: boolean;
  /** Session count before filtering. */
  readonly totalCount?: number;
  /** New title being typed for the selected session (rename mode). */
  readonly rename?: string;
  /** Title of the session awaiting delete confirmation. */
  readonly confirmDelete?: string;
  /** One-line result of the last rename/archive/delete. */
  readonly notice?: string;
  readonly modelLabel?: string;
  readonly agentLabel?: string;
}

export type PickerKind = 'model' | 'agent';

export interface PickerItem {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly active?: boolean;
  readonly model?: ModelInfo;
  readonly agent?: AgentInfo;
}

export interface PickerState {
  readonly kind: PickerKind;
  readonly items: readonly PickerItem[];
  readonly selectedIndex: number;
  readonly scrollOffset: number;
  /** Typed filter text (items are already filtered). */
  readonly filter?: string;
  /** Item count before filtering. */
  readonly totalCount?: number;
}

export type PermissionDecision = 'once' | 'always' | 'reject';

export interface PermissionPromptState {
  readonly request: PermissionRequest;
  readonly pendingCount?: number;
  readonly selectedOption?: 0 | 1 | 2;
  readonly submitting?: boolean;
  readonly error?: string;
}

export type FormFieldAnswer = string | number | boolean | readonly string[];

export interface FormPromptState {
  readonly form: FormInfo;
  readonly fieldIndex: number;
  readonly values: Readonly<Record<string, FormFieldAnswer>>;
  readonly editingText: string;
  readonly editingCursor: number;
  readonly optionIndex: number;
  readonly optionScrollOffset: number;
  readonly submitting?: boolean;
  readonly error?: string;
}

export interface ChatViewState {
  readonly sessionId?: string;
  readonly sessionTitle?: string;
  readonly messages: readonly ChatMessage[];
  readonly streamingText: string;
  readonly activeTools: readonly ChatToolCall[];
  /** Number of wrapped lines scrolled up from the bottom (0 = auto-scroll). */
  readonly scrollOffset: number;
  readonly input: PromptInputState;
  readonly status: SessionStatus;
  readonly modelLabel?: string;
  readonly agentLabel?: string;
  readonly tokens?: TokenUsageInfo;
  readonly notice?: string;
  /** Epoch ms when the current run went busy (drives the RUN m:ss chip). */
  readonly runStartedAt?: number;
  /** Expand reasoning parts instead of folding them to one line. */
  readonly showThinking?: boolean;
  /** Stream reconnect attempt count (0 = first connect). */
  readonly reconnectAttempt?: number;
  /** Epoch ms when the next reconnect attempt fires. */
  readonly nextRetryAt?: number;
}

export interface UiState {
  readonly view: UiView;
  readonly connection: ConnectionState;
  readonly connectionError?: string;
  readonly profileName?: string;
  readonly sessions: SessionsViewState;
  readonly chat: ChatViewState;
  readonly picker: PickerState | null;
  readonly permission: PermissionPromptState | null;
  readonly form: FormPromptState | null;
}

/** Zero-based terminal cursor coordinates within the rendered frame. */
export interface CursorPosition {
  readonly row: number;
  readonly col: number;
}
