export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[body] ?? match;
  });
}

function parseTag(body: string): { name: string; attrs: Record<string, string> } {
  let i = 0;
  const n = body.length;
  while (i < n && /\s/.test(body[i])) i++;
  const start = i;
  while (i < n && !/[\s/]/.test(body[i])) i++;
  const name = body.slice(start, i);
  const attrs: Record<string, string> = {};

  while (i < n) {
    while (i < n && /\s/.test(body[i])) i++;
    if (i >= n) break;
    const keyStart = i;
    while (i < n && !/[\s=]/.test(body[i])) i++;
    const key = body.slice(keyStart, i);
    while (i < n && /\s/.test(body[i])) i++;
    if (body[i] === "=") {
      i++;
      while (i < n && /\s/.test(body[i])) i++;
      const quote = body[i];
      if (quote === '"' || quote === "'") {
        i++;
        const valueStart = i;
        while (i < n && body[i] !== quote) i++;
        attrs[key] = decodeEntities(body.slice(valueStart, i));
        if (i < n) i++;
      } else {
        const valueStart = i;
        while (i < n && !/\s/.test(body[i])) i++;
        attrs[key] = decodeEntities(body.slice(valueStart, i));
      }
    } else if (key) {
      attrs[key] = "";
    }
  }
  return { name, attrs };
}

export function parseXml(input: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const n = input.length;
  let i = 0;

  const addText = (text: string) => {
    if (text) stack[stack.length - 1].text += decodeEntities(text);
  };

  while (i < n) {
    const lt = input.indexOf("<", i);
    if (lt < 0) {
      addText(input.slice(i));
      break;
    }
    if (lt > i) addText(input.slice(i, lt));

    if (input.startsWith("<!--", lt)) {
      const end = input.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (input.startsWith("<![CDATA[", lt)) {
      const end = input.indexOf("]]>", lt + 9);
      stack[stack.length - 1].text += end < 0 ? input.slice(lt + 9) : input.slice(lt + 9, end);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (input.startsWith("<?", lt)) {
      const end = input.indexOf("?>", lt + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (input.startsWith("<!", lt)) {
      const end = input.indexOf(">", lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }

    let j = lt + 1;
    let quote: string | null = null;
    while (j < n) {
      const ch = input[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= n) break;

    const raw = input.slice(lt + 1, j);
    i = j + 1;

    if (raw[0] === "/") {
      const name = raw.slice(1).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = raw.endsWith("/");
    const { name, attrs } = parseTag(selfClosing ? raw.slice(0, -1) : raw);
    const node: XmlNode = { name, attrs, children: [], text: "" };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return root;
}

export function findFirst(node: XmlNode, name: string): XmlNode | undefined {
  if (node.name === name) return node;
  for (const child of node.children) {
    const hit = findFirst(child, name);
    if (hit) return hit;
  }
  return undefined;
}

export function findAll(node: XmlNode, name: string, out: XmlNode[] = []): XmlNode[] {
  if (node.name === name) out.push(node);
  for (const child of node.children) findAll(child, name, out);
  return out;
}
