/**
 * Copy citations or bibliographies for explicit items using the user's
 * Quick Copy setting, without touching the items-pane selection.
 *
 * `ZoteroPane.copySelectedItemsToClipboard` only copies the current
 * selection, and `ZoteroPane.selectItems` switches to the library tab. This
 * module resolves the Quick Copy format itself and calls the same clipboard
 * routines the pane uses, so copying from a reader tab stays on that tab.
 *
 * The module is split into pure steps (parse, plan) and one effectful step
 * (execute). Zotero globals are reached only through `getDefaultDeps`, so
 * every other function can be tested with plain stubs.
 */

export type CopyKind = "citation" | "bibliography";

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type BibliographyFormat = {
  readonly mode: "bibliography";
  readonly styleID: string;
  readonly locale: string;
  readonly asHTML: boolean;
};

export type ExportFormat = {
  readonly mode: "export";
  readonly translatorID: string;
};

/** Quick Copy setting, as returned by `Zotero.QuickCopy.unserializeSetting`. */
export type QuickCopyFormat = BibliographyFormat | ExportFormat;

/** Minimal item shape the planner needs; `Zotero.Item` satisfies it. */
export type CopyableItem = Pick<Zotero.Item, "isRegularItem">;

type PlanItems<T extends CopyableItem> = { readonly items: readonly T[] };

/** A format plus the items to copy with it. */
export type CopyPlan<T extends CopyableItem> =
  | (BibliographyFormat & PlanItems<T> & { readonly asCitations: boolean })
  | (ExportFormat & PlanItems<T>);

export type QuickCopyError =
  | { readonly reason: "unavailable" }
  | { readonly reason: "invalid-format"; readonly detail: string }
  | { readonly reason: "no-regular-items" }
  | { readonly reason: "citations-unsupported-in-export-mode" };

/** Typed facade over the untyped `Zotero.QuickCopy` service. */
export interface QuickCopyService {
  readonly lastActiveURL: string | null | undefined;
  getFormatFromURL(url: string | null | undefined): string;
  unserializeSetting(setting: string): unknown;
}

/**
 * Typed facade over the main window's `Zotero_File_Interface`.
 * zotero-types does not declare `copyItemsToClipboard`, so it lives here.
 */
export interface ClipboardExporter {
  copyItemsToClipboard(
    items: Zotero.Item[],
    styleID: string,
    locale: string,
    asHTML: boolean,
    asCitations: boolean,
  ): void;
  exportItemsToClipboard(items: Zotero.Item[], translatorID: string): void;
}

export interface QuickCopyDeps {
  readonly quickCopy: QuickCopyService;
  readonly exporter: ClipboardExporter;
}

const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const nonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** Validate the untyped object `unserializeSetting` returns. */
export const parseQuickCopyFormat = (
  raw: unknown,
): Result<QuickCopyFormat, QuickCopyError> => {
  if (!isRecord(raw)) {
    return err({
      reason: "invalid-format",
      detail: "setting is not an object",
    });
  }
  if (!nonEmptyString(raw.id)) {
    return err({ reason: "invalid-format", detail: "setting has no id" });
  }

  if (raw.mode === "bibliography") {
    return ok({
      mode: "bibliography",
      styleID: raw.id,
      locale: typeof raw.locale === "string" ? raw.locale : "",
      asHTML: raw.contentType === "html",
    });
  } else if (raw.mode === "export") {
    return ok({ mode: "export", translatorID: raw.id });
  } else {
    return err({
      reason: "invalid-format",
      detail: `unknown mode: ${String(raw.mode)}`,
    });
  }
};

/**
 * Decide what to copy. Mirrors `ZoteroPane.copySelectedItemsToClipboard`:
 * bibliography mode drops notes and attachments, at least one regular item
 * is required, and export mode cannot produce citations.
 */
export const planQuickCopy = <T extends CopyableItem>(
  items: readonly T[],
  format: QuickCopyFormat,
  kind: CopyKind,
): Result<CopyPlan<T>, QuickCopyError> => {
  const regularItems = items.filter((item) => item.isRegularItem());
  if (regularItems.length === 0) {
    return err({ reason: "no-regular-items" });
  }

  if (format.mode === "bibliography") {
    return ok({
      ...format,
      items: regularItems,
      asCitations: kind === "citation",
    });
  } else if (kind === "citation") {
    return err({ reason: "citations-unsupported-in-export-mode" });
  } else {
    return ok({ ...format, items });
  }
};

/** The only step that writes to the clipboard. */
export const executeCopyPlan = (
  plan: CopyPlan<Zotero.Item>,
  exporter: ClipboardExporter,
): void => {
  if (plan.mode === "bibliography") {
    exporter.copyItemsToClipboard(
      [...plan.items],
      plan.styleID,
      plan.locale,
      plan.asHTML,
      plan.asCitations,
    );
  } else {
    exporter.exportItemsToClipboard([...plan.items], plan.translatorID);
  }
};

/** Read and parse the Quick Copy format for the last active URL. */
export const resolveQuickCopyFormat = (
  quickCopy: QuickCopyService,
): Result<QuickCopyFormat, QuickCopyError> => {
  const setting = quickCopy.getFormatFromURL(quickCopy.lastActiveURL);
  return parseQuickCopyFormat(quickCopy.unserializeSetting(setting));
};

const isClipboardExporter = (value: unknown): value is ClipboardExporter =>
  isRecord(value) &&
  typeof value.copyItemsToClipboard === "function" &&
  typeof value.exportItemsToClipboard === "function";

const isQuickCopyService = (value: unknown): value is QuickCopyService =>
  isRecord(value) &&
  typeof value.getFormatFromURL === "function" &&
  typeof value.unserializeSetting === "function";

/** Bind the facades to the live Zotero globals, if present. */
export const getDefaultDeps = (): QuickCopyDeps | null => {
  const quickCopy: unknown = Zotero.QuickCopy;
  const exporter: unknown = Zotero.getMainWindow()?.Zotero_File_Interface;
  if (isQuickCopyService(quickCopy) && isClipboardExporter(exporter)) {
    return { quickCopy, exporter };
  }
  return null;
};

/**
 * Copy a citation or bibliography for `items` with the user's Quick Copy
 * format. Returns the plan that ran, or the reason nothing was copied.
 */
export const copyItemsWithQuickCopy = (
  items: readonly Zotero.Item[],
  kind: CopyKind,
  deps: QuickCopyDeps | null = getDefaultDeps(),
): Result<CopyPlan<Zotero.Item>, QuickCopyError> => {
  if (!deps) {
    return err({ reason: "unavailable" });
  }
  const format = resolveQuickCopyFormat(deps.quickCopy);
  if (!format.ok) {
    return format;
  }
  const plan = planQuickCopy(items, format.value, kind);
  if (plan.ok) {
    executeCopyPlan(plan.value, deps.exporter);
  }
  return plan;
};
