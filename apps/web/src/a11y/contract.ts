/**
 * Markup contracts for assistive technology (TalkBack / VoiceOver):
 * accessible names, roles, live regions, heading order and focusability.
 *
 * The auditor works on server-rendered markup so the contracts can run in
 * plain Node without a browser. It is deliberately structural: the real
 * announcement quality still needs a device pass (documented in
 * docs/ops/RELEASE-ANDROID.md).
 */

export interface MarkupNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: MarkupNode[];
  text: string;
}

export interface A11yIssue {
  readonly rule: string;
  readonly detail: string;
}

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of source.matchAll(/([^\s=]+)(?:\s*=\s*"([^"]*)")?/g)) {
    const key = match[1];
    if (key === undefined) continue;
    attrs[key] = match[2] ?? "";
  }
  return attrs;
}

/**
 * A small, dependency-free HTML tokenizer for React's static markup. It
 * understands quoted attribute values (including ">"), void elements and
 * text; it does not try to repair arbitrary malformed HTML.
 */
export function parseMarkup(markup: string): MarkupNode {
  const root: MarkupNode = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: MarkupNode[] = [root];
  const top = (): MarkupNode => stack[stack.length - 1] ?? root;
  let index = 0;
  while (index < markup.length) {
    const open = markup.indexOf("<", index);
    if (open === -1) {
      top().text += markup.slice(index);
      break;
    }
    top().text += markup.slice(index, open);
    if (markup.startsWith("<!--", open)) {
      const end = markup.indexOf("-->", open + 4);
      index = end === -1 ? markup.length : end + 3;
      continue;
    }
    if (markup[open + 1] === "/") {
      const end = markup.indexOf(">", open);
      const tag = markup.slice(open + 2, end).trim().toLowerCase();
      // Pop to the matching element; a stray close tag is ignored.
      for (let position = stack.length - 1; position > 0; position--) {
        if (stack[position]?.tag === tag) {
          stack.length = position;
          break;
        }
      }
      index = end === -1 ? markup.length : end + 1;
      continue;
    }
    let cursor = open + 1;
    const nameMatch = /^[a-zA-Z][\w:-]*/.exec(markup.slice(cursor));
    if (!nameMatch) {
      top().text += "<";
      index = open + 1;
      continue;
    }
    const tag = nameMatch[0].toLowerCase();
    cursor += nameMatch[0].length;
    let quote: string | undefined;
    let end = cursor;
    for (; end < markup.length; end++) {
      const character = markup[end];
      if (quote) {
        if (character === quote) quote = undefined;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === ">") {
        break;
      }
    }
    const rawAttrs = markup.slice(cursor, end);
    const selfClosing = /\/\s*$/.test(rawAttrs);
    const node: MarkupNode = {
      tag,
      attrs: parseAttributes(selfClosing ? rawAttrs.replace(/\/\s*$/, "") : rawAttrs),
      children: [],
      text: "",
    };
    stack[stack.length - 1]?.children.push(node);
    if (!selfClosing && !VOID_ELEMENTS.has(tag)) stack.push(node);
    index = end + 1;
  }
  return root;
}

export function textContent(node: MarkupNode): string {
  const own = node.text;
  const children = node.children.map(textContent).join("");
  return `${own}${children}`.replace(/\s+/g, " ").trim();
}

export function walk(node: MarkupNode, visit: (node: MarkupNode, ancestors: readonly MarkupNode[]) => void, ancestors: readonly MarkupNode[] = []): void {
  visit(node, ancestors);
  for (const child of node.children) walk(child, visit, [...ancestors, node]);
}

export function findAll(root: MarkupNode, predicate: (node: MarkupNode) => boolean): MarkupNode[] {
  const found: MarkupNode[] = [];
  walk(root, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

function isFocusable(node: MarkupNode): boolean {
  const attrs = node.attrs;
  if (attrs["aria-hidden"] === "true" || attrs.hidden !== undefined) return false;
  if (attrs.disabled !== undefined) return false;
  const tabindex = attrs.tabindex === undefined ? undefined : Number(attrs.tabindex);
  if (tabindex !== undefined && Number.isFinite(tabindex)) return tabindex >= 0;
  if (node.tag === "a") return attrs.href !== undefined;
  if (node.tag === "input") return attrs.type !== "hidden";
  if (["button", "select", "textarea", "summary"].includes(node.tag)) return true;
  if ((node.tag === "audio" || node.tag === "video") && attrs.controls !== undefined) return true;
  return attrs.contenteditable === "true";
}

function authorName(node: MarkupNode, ids: ReadonlyMap<string, MarkupNode>): string {
  const labelledBy = node.attrs["aria-labelledby"];
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => ids.get(id))
      .filter((target): target is MarkupNode => target !== undefined)
      .map(textContent)
      .join(" ")
      .trim();
    if (text !== "") return text;
  }
  const ariaLabel = (node.attrs["aria-label"] ?? "").trim();
  if (ariaLabel !== "") return ariaLabel;
  const title = (node.attrs.title ?? "").trim();
  if (title !== "") return title;
  return "";
}

function accessibleName(node: MarkupNode, ids: ReadonlyMap<string, MarkupNode>, labelledControls: ReadonlySet<string>): string {
  const attrs = node.attrs;
  const author = authorName(node, ids);
  if (author !== "") return author;
  if (node.tag === "input") {
    if (attrs.type === "submit" || attrs.type === "button" || attrs.type === "reset") return (attrs.value ?? "").trim();
    if (attrs.type === "image") return (attrs.alt ?? "").trim();
    if (attrs.id && labelledControls.has(attrs.id)) return "label";
  }
  if (node.tag === "select" || node.tag === "textarea") {
    if (attrs.id && labelledControls.has(attrs.id)) return "label";
  }
  const text = textContent(node);
  if (text !== "") return text;
  if (attrs.alt !== undefined) return attrs.alt.trim();
  return "";
}

/**
 * Audits one rendered tree. Empty means the structural a11y contract holds.
 */
export function auditMarkup(root: MarkupNode): A11yIssue[] {
  const issues: A11yIssue[] = [];
  const ids = new Map<string, MarkupNode>();
  /** @type {{ node: MarkupNode; ancestors: readonly MarkupNode[] }[]} */
  const nodes: { node: MarkupNode; ancestors: readonly MarkupNode[] }[] = [];
  walk(root, (node, ancestors) => nodes.push({ node, ancestors }));

  for (const { node } of nodes) {
    const id = node.attrs.id;
    if (id === undefined || id === "") continue;
    if (ids.has(id)) issues.push({ rule: "duplicate-id", detail: `id "${id}" is used more than once` });
    else ids.set(id, node);
  }
  const labelledControls = new Set(
    nodes
      .filter(({ node }) => node.tag === "label")
      .map(({ node }) => node.attrs.for)
      .filter((id): id is string => id !== undefined),
  );

  let previousHeading = 0;
  for (const { node, ancestors } of nodes) {
    const attrs = node.attrs;
    const focusable = isFocusable(node);
    const hidden = ancestors.some((ancestor) => ancestor.attrs["aria-hidden"] === "true" || ancestor.attrs.hidden !== undefined);
    if (focusable && hidden) {
      issues.push({ rule: "hidden-focusable", detail: `<${node.tag}> is focusable inside an aria-hidden or hidden subtree` });
    }
    if (["button", "a", "input", "select", "textarea"].includes(node.tag) && focusable) {
      if (accessibleName(node, ids, labelledControls) === "") {
        issues.push({ rule: "control-name", detail: `<${node.tag}> has no accessible name` });
      }
    }
    if (node.tag === "img" && attrs.alt === undefined && attrs["aria-hidden"] !== "true" && !hidden) {
      issues.push({ rule: "img-alt", detail: `<img src="${attrs.src ?? ""}"> has no alt attribute` });
    }
    if (node.tag === "svg" && attrs["aria-hidden"] !== "true" && !hidden && !(attrs.role === "img" && accessibleName(node, ids, labelledControls) !== "")) {
      const parent = ancestors[ancestors.length - 1];
      const where = parent === undefined ? "" : ` inside <${parent.tag}${parent.attrs.class ? ` class="${parent.attrs.class.slice(0, 80)}"` : ""}>`;
      issues.push({ rule: "svg-name", detail: `inline <svg> is neither aria-hidden nor a named image${where}` });
    }
    if (attrs.tabindex !== undefined) {
      const value = Number(attrs.tabindex);
      if (Number.isFinite(value) && value > 0) issues.push({ rule: "tabindex", detail: `tabindex="${attrs.tabindex}" changes the focus order` });
    }
    if (attrs["aria-labelledby"] !== undefined) {
      for (const id of attrs["aria-labelledby"].split(/\s+/)) {
        if (!ids.has(id)) issues.push({ rule: "aria-labelledby", detail: `aria-labelledby references missing id "${id}"` });
      }
    }
    if (attrs["aria-live"] !== undefined && !["polite", "assertive", "off"].includes(attrs["aria-live"])) {
      issues.push({ rule: "aria-live", detail: `aria-live="${attrs["aria-live"]}" is not a valid value` });
    }
    const role = attrs.role;
    if (role !== undefined && ["status", "alert", "log"].includes(role)) {
      if (attrs["aria-live"] === "off") issues.push({ rule: "aria-live", detail: `role=${role} must not be aria-live=off` });
      if (textContent(node) === "") issues.push({ rule: "live-empty", detail: `role=${role} has no text to announce` });
    }
    if ((role === "dialog" || role === "alertdialog") && authorName(node, ids) === "") {
      issues.push({ rule: "dialog-name", detail: `role=${role} has no accessible name` });
    }
    const heading = /^h([1-6])$/.exec(node.tag);
    if (heading) {
      const level = Number(heading[1]);
      if (previousHeading !== 0 && level > previousHeading + 1) {
        issues.push({ rule: "heading-order", detail: `h${level} follows h${previousHeading}` });
      }
      previousHeading = level;
    }
  }
  return issues;
}
