import { sanitizeDisplayText } from '../../ui/renderer.ts';
import { computeListScrollOffset, formatCompactTimestamp } from '../../ui/views/sessions.ts';
import type { PixelCanvas } from '../canvas.ts';
import { drawHintBar, drawSelectedRow, drawStatusBarFrame, STATUS_TEXT_Y } from '../chrome.ts';
import { getSpinnerIconName } from '../font.ts';
import { GUI_LAYOUT, GUI_THEME, type GuiState, type ProjectListItem } from '../types.ts';
import { keycapFor } from './help.ts';
import { connectionDotColor } from './sessions.ts';
import { truncateStart } from './paste.ts';

const HEADER_H = 15;
export const PROJECT_ROW_H = 22;
/** Rows (projects + the "All sessions" row) that fit above the hint bar (5 at 320x170). */
export const PROJECTS_VISIBLE_ROWS = Math.floor(
  (170 - GUI_LAYOUT.statusBarH - HEADER_H - GUI_LAYOUT.hintBarH) / PROJECT_ROW_H,
);

function oneLine(text: string): string {
  return sanitizeDisplayText(text).replace(/\s*\n+\s*/g, ' ');
}

interface ProjectRecord {
  readonly id: string;
  readonly name?: string;
  readonly canonical: string;
  readonly time: { readonly active?: number; readonly archived?: number };
}

/**
 * One row per folder, most recently active first. OpenCode can hold several
 * project records for one folder (before `git init`, after the root commit
 * changes); each keeps its own sessions, so the row remembers every id.
 */
export function groupProjectsByFolder(list: readonly ProjectRecord[]): ProjectListItem[] {
  const byFolder = new Map<string, ProjectRecord[]>();
  for (const p of list) {
    if (p.time.archived) continue;
    const group = byFolder.get(p.canonical);
    if (group) group.push(p);
    else byFolder.set(p.canonical, [p]);
  }
  const rows = [...byFolder.values()].map((group): ProjectListItem => {
    const sorted = [...group].sort((a, b) => (b.time.active ?? 0) - (a.time.active ?? 0));
    const newest = sorted[0]!;
    const named = sorted.find((p) => p.name?.trim());
    return {
      id: newest.id,
      ids: sorted.map((p) => p.id),
      name: projectDisplayName(named ?? newest),
      directory: newest.canonical,
      activeAt: newest.time.active,
    };
  });
  return rows.sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0));
}

/** Projects active this recently (or with something waiting) show by default. */
export const RECENT_PROJECT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Which projects to list: a filter searches every project by name or path;
 * otherwise only recent ones, unless older ones are shown (or none are recent).
 */
export function visibleProjects(
  all: readonly ProjectListItem[],
  options: { readonly nowMs: number; readonly showOlder: boolean; readonly filter: string },
): { readonly items: ProjectListItem[]; readonly olderCount: number } {
  const query = options.filter.trim().toLowerCase();
  if (query) {
    return {
      items: all.filter(
        (p) => p.name.toLowerCase().includes(query) || p.directory.toLowerCase().includes(query),
      ),
      olderCount: 0,
    };
  }
  const recent = all.filter(
    (p) => (p.waiting ?? 0) > 0 || (p.activeAt ?? 0) >= options.nowMs - RECENT_PROJECT_MS,
  );
  if (recent.length === 0) return { items: [...all], olderCount: 0 };
  return { items: options.showOlder ? [...all] : recent, olderCount: all.length - recent.length };
}

/** Row layout under the projects: the optional "older projects" toggle, then "All sessions". */
export function projectRowLayout(itemCount: number, olderCount: number): {
  readonly toggleRow: number;
  readonly allRow: number;
  readonly rowCount: number;
} {
  const toggleRow = olderCount > 0 ? itemCount : -1;
  const allRow = itemCount + (toggleRow >= 0 ? 1 : 0);
  return { toggleRow, allRow, rowCount: allRow + 1 };
}

/** Display name: the project's own name, else the last folder of its path. */
export function projectDisplayName(project: { name?: string; canonical: string }): string {
  const named = project.name?.trim();
  if (named) return oneLine(named);
  const parts = project.canonical.split(/[\\/]+/).filter(Boolean);
  return oneLine(parts[parts.length - 1] ?? project.canonical);
}

function drawProjectRow(
  canvas: PixelCanvas,
  item: ProjectListItem,
  index: number,
  selected: boolean,
  y: number,
  rightX: number,
  nowMs: number,
): void {
  if (selected) drawSelectedRow(canvas, 0, y, rightX + 6, PROJECT_ROW_H);
  const titleY = y + 2;
  const detailY = titleY + 10;
  const textX = 17;
  canvas.drawText(index < 9 ? String(index + 1) : ' ', 6, titleY, selected ? GUI_THEME.accent : GUI_THEME.textDim);

  const waiting = item.waiting ?? 0;
  const right = waiting > 0 ? `▲ ${waiting}` : item.activeAt ? formatCompactTimestamp(item.activeAt, nowMs) : '';
  const rightColor = waiting > 0 ? GUI_THEME.yellow : selected ? GUI_THEME.textMuted : GUI_THEME.textDim;
  const rightW = right ? canvas.measureText(right).width : 0;
  if (right) canvas.drawText(right, rightX - rightW, titleY, rightColor);
  canvas.drawText(item.name, textX, titleY, GUI_THEME.text, {
    maxWidth: Math.max(12, rightX - rightW - 6 - textX),
  });
  // Keep the end of the path: the folder names that tell projects apart.
  const dir = truncateStart(canvas, oneLine(item.directory), rightX - textX);
  canvas.drawText(dir, textX, detailY, selected ? GUI_THEME.textMuted : GUI_THEME.textDim);
}

/** Render the Projects screen: status bar, header line, two-line rows, "All sessions", hint bar. */
export function renderProjectsView(
  state: GuiState,
  canvas: PixelCanvas,
  nowMs: number = Date.now(),
): void {
  const w = canvas.width;
  const h = canvas.height;
  const projects = state.projects ?? { items: [], selectedIndex: 0, scrollOffset: 0 };

  canvas.clear(GUI_THEME.bg);
  const bodyTop = drawStatusBarFrame(canvas);
  canvas.drawIcon('dot', 4, 4, connectionDotColor(state.connection));
  const profile = oneLine(state.sessions.profileName || state.profileName || 'local');
  const version = state.serverInfoLabel ? oneLine(state.serverInfoLabel) : '';
  const versionW = version ? canvas.measureText(version).width : 0;
  canvas.drawText(profile, 14, STATUS_TEXT_Y, GUI_THEME.text, {
    maxWidth: Math.max(30, w - 14 - 4 - (versionW ? versionW + 10 : 0)),
  });
  if (version) canvas.drawText(version, w - 4 - versionW, STATUS_TEXT_Y, GUI_THEME.textMuted);

  const count = projects.items.length;
  const total = projects.totalCount ?? count;
  const filter = projects.filter ?? '';
  const textY = bodyTop + 4;
  if (projects.filtering || filter) {
    const countText = `${count} of ${total}`;
    const countW = canvas.measureText(countText).width;
    canvas.drawText(countText, w - 6 - countW, textY, GUI_THEME.textDim);
    canvas.drawText('/', 6, textY, GUI_THEME.accent);
    const shown = canvas.truncateTextToWidth(oneLine(filter), w - 6 - countW - 8 - 16);
    canvas.drawText(shown, 16, textY, projects.filtering ? GUI_THEME.text : GUI_THEME.textMuted);
    if (projects.filtering) {
      canvas.fillRect(16 + canvas.measureText(shown).advanceWidth, textY - 1, 6, 9, GUI_THEME.accent);
    }
  } else {
    canvas.drawText('Projects', 6, textY, GUI_THEME.textMuted);
    const countText = `${total} project${total === 1 ? '' : 's'}`;
    canvas.drawText(countText, w - 6 - canvas.measureText(countText).width, textY, GUI_THEME.textDim);
  }

  const listTop = bodyTop + HEADER_H;
  const hintTop = h - GUI_LAYOUT.hintBarH;
  const visibleRows = Math.max(1, Math.floor((hintTop - listTop) / PROJECT_ROW_H));

  if (projects.loading && count === 0) {
    canvas.drawIcon(getSpinnerIconName(state.spinnerTick ?? 0), 6, listTop + 3, GUI_THEME.accent);
    canvas.drawText('loading projects…', 17, listTop + 2, GUI_THEME.textMuted);
  } else {
    // Extra rows: the older-projects toggle (if any), then "All sessions", like "+ Add server".
    const layout = projectRowLayout(count, projects.olderCount ?? 0);
    const rows = layout.rowCount;
    const selected = Math.max(0, Math.min(projects.selectedIndex, rows - 1));
    const offset = computeListScrollOffset(selected, projects.scrollOffset, rows, visibleRows);
    const overflow = rows > visibleRows;
    const rightX = w - (overflow ? 9 : 6);
    const end = Math.min(rows, offset + visibleRows);
    for (let i = offset; i < end; i++) {
      const y = listTop + (i - offset) * PROJECT_ROW_H;
      const item = projects.items[i];
      if (item) {
        drawProjectRow(canvas, item, i, i === selected, y, rightX, nowMs);
        continue;
      }
      if (i === selected) drawSelectedRow(canvas, 0, y, rightX + 6, PROJECT_ROW_H);
      if (i === layout.toggleRow) {
        const older = projects.olderCount ?? 0;
        const label = projects.showingOlder
          ? '− Hide older projects'
          : `+ ${older} older project${older === 1 ? '' : 's'}`;
        canvas.drawText(label, 17, y + 2, GUI_THEME.textMuted);
        canvas.drawText('no activity in 30 days', 17, y + 12, GUI_THEME.textDim, { maxWidth: rightX - 17 });
        continue;
      }
      canvas.drawText('All sessions', 17, y + 2, GUI_THEME.accent);
      const detail = projects.error ? `✗ ${oneLine(projects.error)}` : 'every project, newest first';
      canvas.drawText(detail, 17, y + 12, projects.error ? GUI_THEME.red : GUI_THEME.textDim, {
        maxWidth: rightX - 17,
      });
    }
    if (overflow) {
      const trackH = visibleRows * PROJECT_ROW_H;
      canvas.fillRect(w - 3, listTop, 2, trackH, GUI_THEME.scrollbarTrack);
      const thumbH = Math.max(6, Math.round((visibleRows / rows) * trackH));
      const maxOff = Math.max(1, rows - visibleRows);
      const thumbY = listTop + Math.round((offset / maxOff) * (trackH - thumbH));
      canvas.fillRect(w - 3, thumbY, 2, thumbH, GUI_THEME.scrollbarThumb);
    }
  }

  if (projects.filtering) {
    drawHintBar(canvas, [{ key: '⏎', label: 'open' }, { key: '↑↓', label: 'move' }], { key: 'Esc', label: 'done' });
    return;
  }
  drawHintBar(
    canvas,
    [
      { key: '⏎', label: 'open' },
      { key: 'n', label: 'new' },
      { key: '/', label: 'filter' },
      { key: keycapFor('switch_server', 'projects', ['Alt+g'], 'Alt g'), label: 'server' },
    ],
    { key: '?', label: 'keys' },
  );
}
