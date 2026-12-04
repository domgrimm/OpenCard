import type { KeyContext } from '../keymap.ts';
import {
  DEFAULT_LOCAL_PROFILE,
  type ProfileSummary,
} from '../profiles.ts';
import {
  compactModelLabel,
  formatTokenCount,
} from '../ui/views/chat.ts';
import {
  computeListScrollOffset,
  formatCompactTimestamp,
} from '../ui/views/sessions.ts';
import {
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  PixelCanvas,
} from './canvas.ts';
import type { GuiState } from './types.ts';
import { renderChatView, renderPickerModal } from './views/chat.ts';
import {
  CONNECT_AUTH_METHODS,
  CONNECT_FIELD_ORDER,
  applyConnectKeyAction,
  buildProfileFromConnectState,
  createConnectViewState,
  renderConnectView,
} from './views/connect.ts';
import {
  applyFormKeyAction,
  createFormPromptState,
  formFieldAcceptsText,
  getVisibleFormFields,
  renderFormOverlay,
} from './views/form.ts';
import {
  getPermissionDecisionForAction,
  renderPermissionOverlay,
} from './views/permission.ts';
import { renderHelpOverlay } from './views/help.ts';
import { renderPasteView } from './views/paste.ts';
import { renderProjectsView } from './views/projects.ts';
import { renderServersView } from './views/servers.ts';
import { renderSessionsView } from './views/sessions.ts';

export {
  CONNECT_AUTH_METHODS,
  CONNECT_FIELD_ORDER,
  applyConnectKeyAction,
  applyFormKeyAction,
  buildProfileFromConnectState,
  compactModelLabel,
  computeListScrollOffset,
  createConnectViewState,
  createFormPromptState,
  formatCompactTimestamp,
  formatTokenCount,
  getPermissionDecisionForAction,
  getVisibleFormFields,
};

/** Create a clean initial `GuiState` suitable for startup and tests. */
export function createDefaultGuiState(
  overrides?: Partial<GuiState> & {
    readonly profiles?: readonly ProfileSummary[];
  },
): GuiState {
  const defaultProfiles: readonly ProfileSummary[] = overrides?.profiles ?? [
    {
      name: 'local',
      profile: { ...DEFAULT_LOCAL_PROFILE },
      isDefault: true,
    },
  ];
  const profileName = overrides?.profileName ?? defaultProfiles[0]?.name ?? 'local';

  return {
    activeView: 'connect',
    connection: 'disconnected',
    profileName,
    connect: createConnectViewState(defaultProfiles, profileName),
    sessions: {
      profileName,
      items: [],
      selectedIndex: 0,
      scrollOffset: 0,
    },
    chat: {
      messages: [],
      streamingText: '',
      activeTools: [],
      scrollOffset: 0,
      input: { text: '', cursor: 0 },
      status: { type: 'idle' },
    },
    picker: null,
    permission: null,
    form: null,
    spinnerTick: 0,
    ...overrides,
  };
}

/**
 * Resolve the active `KeyContext` for `KeyParser` / `pollEvents` given `state`.
 */
export function getGuiKeyContext(state: GuiState): KeyContext {
  if (state.permission !== null) {
    return 'permission';
  }
  if (state.form !== null) {
    return formFieldAcceptsText(state.form) ? 'form' : 'form_choice';
  }
  if (state.helpOpen) {
    return 'help';
  }
  if (state.paste) {
    return 'paste';
  }
  if (state.picker !== null) {
    return 'picker';
  }
  if (state.activeView === 'servers') {
    return 'servers';
  }
  if (state.activeView === 'connect') {
    return state.connect.step === 1 ? 'connect_menu' : 'connect';
  }
  if (state.activeView === 'projects') {
    // Picker context has no bare-letter bindings, so typed text reaches the filter.
    return state.projects?.filtering ? 'picker' : 'projects';
  }
  if (state.activeView === 'sessions') {
    // Picker context has no bare-letter bindings, so typed text reaches the filter.
    return state.sessions.filtering || state.sessions.rename !== undefined ? 'picker' : 'sessions';
  }
  return 'chat';
}

/**
 * Render the complete 320x170 pixel UI frame (active screen + modal overlays)
 * into `canvas` (creating a 320x170 `PixelCanvas` when omitted).
 */
export function renderGuiFrame(
  state: GuiState,
  canvas?: PixelCanvas,
  nowMs: number = Date.now(),
): PixelCanvas {
  const target =
    canvas ?? new PixelCanvas(DEFAULT_CANVAS_WIDTH, DEFAULT_CANVAS_HEIGHT);
  target.clearClip();

  if (state.paste) {
    renderPasteView(state.paste, target);
  } else if (state.activeView === 'servers') {
    renderServersView(state, target, nowMs);
  } else if (state.activeView === 'connect') {
    renderConnectView(state, target);
  } else if (state.activeView === 'projects') {
    renderProjectsView(state, target, nowMs);
  } else if (state.activeView === 'sessions') {
    renderSessionsView(state, target, nowMs);
  } else {
    renderChatView(state, target, nowMs);
  }

  if (state.activeView !== 'chat' && state.picker !== null && !state.paste) {
    renderPickerModal(state.picker, state, target);
  }
  if (state.helpOpen) {
    renderHelpOverlay(state, target);
  }
  if (state.permission !== null) {
    renderPermissionOverlay(state.permission, target);
  } else if (state.form !== null) {
    renderFormOverlay(state.form, target);
  }

  target.clearClip();
  return target;
}
