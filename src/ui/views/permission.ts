import type { KeyAction } from '../../keymap.ts';
import {
  ANSI,
  normalizeTerminalSize,
  sanitizeDisplayText,
  truncateAnsi,
} from '../renderer.ts';
import type {
  PermissionDecision,
  PermissionPromptState,
  TerminalSize,
} from '../types.ts';

/** Map a semantic KeyAction in 'permission' context to a permission decision. */
export function getPermissionDecisionForAction(
  action: KeyAction,
): PermissionDecision | null {
  switch (action.type) {
    case 'approve':
      return 'once';
    case 'approve_always':
      return 'always';
    case 'reject':
      return 'reject';
    case 'select_option':
      if (action.index === 0) return 'once';
      if (action.index === 1) return 'always';
      if (action.index === 2) return 'reject';
      return null;
    default:
      return null;
  }
}

function formatOptionChip(
  label: string,
  selected: boolean,
  color: string,
): string {
  if (selected) {
    return `${ANSI.inverse}${color}${label}${ANSI.reset}`;
  }
  return `${color}${label}${ANSI.reset}`;
}

/**
 * Render the inline permission prompt reusing the bottom rows of the chat view.
 * Returns between 1 and `maxRows` (default 3) lines, each `<= cols` visible chars.
 */
export function renderPermissionPanel(
  permission: PermissionPromptState,
  size?: Partial<TerminalSize>,
  maxRows = 3,
): string[] {
  const { cols, rows } = normalizeTerminalSize(size);
  const budget = Math.max(0, Math.min(rows, maxRows));
  if (cols <= 0 || budget <= 0) {
    return [];
  }

  const req = permission.request;
  const countBadge =
    permission.pendingCount && permission.pendingCount > 1
      ? `(${permission.pendingCount})`
      : '';
  const actionText = sanitizeDisplayText(req.action || 'allow').replace(
    /\n+/g,
    ' ',
  );
  const resourceText = sanitizeDisplayText(
    req.resources.join(', ') || req.message || '',
  ).replace(/\n+/g, ' ');

  const headerLine = truncateAnsi(
    `${ANSI.bold}${ANSI.yellow}PERM${countBadge}${ANSI.reset}: ${ANSI.bold}${actionText}${ANSI.reset}${
      resourceText.length > 0 ? ` ${resourceText}` : ''
    }`,
    cols,
    '…',
  );

  let footerLine: string;
  if (permission.submitting) {
    footerLine = truncateAnsi(
      `${ANSI.dim}Sending permission reply...${ANSI.reset}`,
      cols,
      '…',
    );
  } else if (permission.error) {
    const err = sanitizeDisplayText(permission.error).replace(/\n+/g, ' ');
    footerLine = truncateAnsi(
      `${ANSI.red}Err:${err}${ANSI.reset} ${ANSI.dim}[y/a/n]${ANSI.reset}`,
      cols,
      '…',
    );
  } else if (cols >= 27) {
    const sel = permission.selectedOption;
    const once = formatOptionChip('[y]Once', sel === 0, ANSI.green);
    const always = formatOptionChip('[a]Always', sel === 1, ANSI.cyan);
    const reject = formatOptionChip('[n]Reject', sel === 2, ANSI.red);
    footerLine = truncateAnsi(`${once} ${always} ${reject}`, cols, '…');
  } else {
    footerLine = truncateAnsi(
      `${ANSI.green}y:1x${ANSI.reset} ${ANSI.cyan}a:all${ANSI.reset} ${ANSI.red}n:no${ANSI.reset}`,
      cols,
      '…',
    );
  }

  if (budget === 1) {
    return [footerLine];
  }

  if (budget === 2) {
    return [headerLine, footerLine];
  }

  const detailText = req.message
    ? sanitizeDisplayText(req.message).replace(/\n+/g, ' ')
    : req.resources.length > 1
      ? sanitizeDisplayText(req.resources.slice(1).join(', ')).replace(
          /\n+/g,
          ' ',
        )
      : '';

  if (detailText.length > 0) {
    const detailLine = truncateAnsi(
      `${ANSI.dim}${detailText}${ANSI.reset}`,
      cols,
      '…',
    );
    return [headerLine, detailLine, footerLine];
  }

  return [headerLine, footerLine];
}
