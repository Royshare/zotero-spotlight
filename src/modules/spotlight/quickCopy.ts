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

type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

type StyleFormat = {
  readonly mode: "style";
  readonly styleID: string;
  readonly locale: string;
  readonly asHTML: boolean;
};

type ExportFormat = {
  readonly mode: "export";
  readonly translatorID: string;
};

/** Quick Copy setting, parsed from `Zotero.QuickCopy.unserializeSetting`. */
type QuickCopyFormat = StyleFormat | ExportFormat;

type PlanItems = { readonly items: readonly Zotero.Item[] };

/** A format plus the items to copy with it. */
type CopyPlan =
  | (StyleFormat & PlanItems & { readonly kind: CopyKind })
  | (ExportFormat & PlanItems);

type QuickCopyError =
  | { readonly reason: "unavailable" }
  | { readonly reason: "invalid-format"; readonly detail: string }
  | { readonly reason: "no-regular-items" }
  | { readonly reason: "citations-unsupported-in-export-mode" };

/** Typed facade over the untyped `Zotero.QuickCopy` service. */
interface QuickCopyService {
  readonly lastActiveURL: string | null | undefined;
  getFormatFromURL(url: string | null | undefined): string;
  unserializeSetting(setting: string): unknown;
}

/**
 * Typed facade over the main window's `Zotero_File_Interface`.
 * zotero-types does not declare `copyItemsToClipboard`, so it lives here.
 */
interface ClipboardExporter {
  copyItemsToClipboard(
    items: Zotero.Item[],
    styleID: string,
    locale: string,
    asHTML: boolean,
    asCitations: boolean,
  ): void;
  exportItemsToClipboard(items: Zotero.Item[], translatorID: string): void;
}

interface QuickCopyDeps {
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
const parseQuickCopyFormat = (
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

  // Zotero calls citation-style formats "bibliography" mode, even though the
  // same style also produces citations. Rename it to "style" here so the
  // rest of this module reads naturally.
  if (raw.mode === "bibliography") {
    return ok({
      mode: "style",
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
 * style mode drops notes and attachments, at least one regular item
 * is required, and export mode cannot produce citations.
 */
const planQuickCopy = (
  items: readonly Zotero.Item[],
  format: QuickCopyFormat,
  kind: CopyKind,
): Result<CopyPlan, QuickCopyError> => {
  const regularItems = items.filter((item) => item.isRegularItem());
  if (regularItems.length === 0) {
    return err({ reason: "no-regular-items" });
  }

  if (format.mode === "style") {
    return ok({ ...format, items: regularItems, kind });
  } else if (kind === "citation") {
    return err({ reason: "citations-unsupported-in-export-mode" });
  } else {
    return ok({ ...format, items });
  }
};

/** The only step that writes to the clipboard. */
const executeCopyPlan = (plan: CopyPlan, exporter: ClipboardExporter): void => {
  if (plan.mode === "style") {
    exporter.copyItemsToClipboard(
      [...plan.items],
      plan.styleID,
      plan.locale,
      plan.asHTML,
      plan.kind === "citation",
    );
  } else {
    exporter.exportItemsToClipboard([...plan.items], plan.translatorID);
  }
};

/** Read and parse the Quick Copy format for the last active URL. */
const resolveQuickCopyFormat = (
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
const getDefaultDeps = (): QuickCopyDeps | null => {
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
): Result<CopyPlan, QuickCopyError> => {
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
