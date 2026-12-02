import { deflateRawSync } from "node:zlib";
import { blocksOf, type Block, type DraftMeta } from "../writing/draft.ts";

/**
 * The "document" target: a Word file (.docx) the owner can read, comment
 * on, paste into any website builder or upload to Google Docs. Written
 * here with no dependency: a zip of a few XML parts.
 */

/* ---------- Zip ---------- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip archive of the given files (deflated), as Word and every unzip tool read it. */
export function zip(files: { name: string; data: Buffer }[], date = new Date()) {
  const time = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) & 0xffff;
  const day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const packed = deflateRawSync(file.data);
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/* ---------- Word XML ---------- */

const xml = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean; link?: string };

/** Inline Markdown as Word runs: links, code, bold and italic. */
export function runsOf(markdown: string): Run[] {
  const runs: Run[] = [];
  const pattern = /!\[([^\]]*)\]\([^)]*\)|\[([^\]]+)\]\(\s*<?([^)\s>]+)>?[^)]*\)|`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\w])_([^_\s][^_]*)_(?![\w])/g;
  let last = 0;
  for (const match of markdown.matchAll(pattern)) {
    if (match.index! > last) runs.push({ text: markdown.slice(last, match.index) });
    if (match[1] !== undefined) runs.push({ text: `[Image: ${match[1] || "no alt text"}]`, italic: true });
    else if (match[2] !== undefined) runs.push({ text: match[2].replace(/[*_`]/g, ""), link: match[3] });
    else if (match[4] !== undefined) runs.push({ text: match[4], code: true });
    else if (match[5] !== undefined || match[6] !== undefined) runs.push({ text: match[5] ?? match[6], bold: true });
    else runs.push({ text: match[7] ?? match[8], italic: true });
    last = match.index! + match[0].length;
  }
  if (last < markdown.length) runs.push({ text: markdown.slice(last) });
  return runs.filter((run) => run.text);
}

class DocumentWriter {
  readonly links: string[] = [];
  readonly parts: string[] = [];

  private run(run: Run) {
    const props = [run.bold ? "<w:b/>" : "", run.italic ? "<w:i/>" : "", run.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : "", run.link ? '<w:rStyle w:val="Hyperlink"/>' : ""].join("");
    const body = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(run.text)}</w:t></w:r>`;
    if (!run.link || !/^(https?:|mailto:)/i.test(run.link)) return body;
    this.links.push(run.link);
    return `<w:hyperlink r:id="rIdLink${this.links.length}" w:history="1">${body}</w:hyperlink>`;
  }

  paragraph(markdown: string, options: { style?: string; prefix?: string; indent?: number; bold?: boolean } = {}) {
    const props = [options.style ? `<w:pStyle w:val="${options.style}"/>` : "", options.indent ? `<w:ind w:left="${options.indent}" w:hanging="280"/>` : ""].join("");
    const runs = [...(options.prefix ? [{ text: options.prefix }] : []), ...runsOf(markdown).map((run) => (options.bold ? { ...run, bold: true } : run))];
    this.parts.push(`<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${runs.map((run) => this.run(run)).join("")}</w:p>`);
  }

  table(rows: string[][], header: boolean) {
    const width = Math.max(...rows.map((row) => row.length));
    const cell = (text: string, bold: boolean) => {
      const saved = this.parts.length;
      this.paragraph(text, { bold });
      const content = this.parts.splice(saved).join("");
      return `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${content}</w:tc>`;
    };
    const body = rows.map((row, index) => `<w:tr>${Array.from({ length: width }, (_, column) => cell(row[column] ?? "", header && index === 0)).join("")}</w:tr>`).join("");
    this.parts.push(
      `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>${Array.from({ length: width }, () => "<w:gridCol/>").join("")}</w:tblGrid>${body}</w:tbl><w:p/>`,
    );
  }

  block(block: Block) {
    switch (block.kind) {
      case "heading":
        return this.paragraph(block.lines[0].replace(/^\s{0,3}#{1,6}\s+/, ""), { style: block.level === 1 ? "Title" : `Heading${Math.min(3, (block.level ?? 2) - 1)}` });
      case "paragraph":
        return this.paragraph(block.lines.map((line) => line.trim()).join(" "));
      case "quote":
        return this.paragraph(block.lines.map((line) => line.replace(/^\s*>\s?/, "")).join(" "), { style: "Quote" });
      case "code":
        for (const line of block.lines.slice(1, -1)) this.paragraph("", { style: "Code", prefix: line || " " });
        return;
      case "table": {
        const rows = block.lines.filter((line) => line.trim() && !/^\s*\|?\s*:?-{3,}/.test(line)).map((line) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()));
        return this.table(rows, block.lines.some((line) => /^\s*\|?\s*:?-{3,}/.test(line)));
      }
      default: {
        let number = 0;
        for (const line of block.lines) {
          const item = line.match(/^\s*([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);
          if (!item) continue;
          number += 1;
          const prefix = item[2] !== undefined ? (item[2].trim() ? "☑ " : "☐ ") : /\d/.test(item[1]) ? `${number}. ` : "• ";
          this.paragraph(item[3], { prefix, indent: 360 });
        }
      }
    }
  }
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Small"><w:name w:val="Small"/><w:basedOn w:val="Normal"/><w:rPr><w:color w:val="595959"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1F4FD8"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:color="BFBFBF"/></w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

/** The draft as a .docx: the page itself, then its publishing details (title, description, address, images, structured data). */
export function draftDocx(meta: DraftMeta, body: string, options: { piece: string; now?: Date }) {
  const now = options.now ?? new Date();
  const writer = new DocumentWriter();
  for (const block of blocksOf(body)) writer.block(block);

  writer.paragraph("For publishing", { style: "Heading1" });
  const details: string[][] = [
    ["Title", String(meta.title ?? "")],
    ["Description", String(meta.description ?? "")],
    ["Address", String(meta.slug ?? "")],
    ["Language", String(meta.language ?? "")],
    ["Target questions", (meta.target_questions ?? []).join(" / ")],
    ...(meta.images ?? []).map((image, index): string[] => [`Image ${index + 1}`, `${image.description ?? ""} (alt text: ${image.alt ?? ""})`]),
  ];
  writer.table([["Field", "Value"], ...details], true);
  if (meta.schema) {
    writer.paragraph("Structured data (JSON-LD), for the page's head:", { style: "Small" });
    const schema = typeof meta.schema === "string" ? meta.schema : JSON.stringify(meta.schema, null, 2);
    for (const line of schema.trim().split("\n")) writer.paragraph("", { style: "Code", prefix: line || " " });
  }
  writer.paragraph(`Drafted with Answerkit, piece ${options.piece}, ${now.toISOString().slice(0, 10)}.`, { style: "Small" });

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${writer.parts.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${writer.links
    .map((link, index) => `<Relationship Id="rIdLink${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(link)}" TargetMode="External"/>`)
    .join("")}</Relationships>`;
  const title = String(meta.title ?? options.piece);
  const files = [
    {
      name: "[Content_Types].xml",
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    },
    { name: "word/document.xml", text: document },
    { name: "word/_rels/document.xml.rels", text: rels },
    { name: "word/styles.xml", text: STYLES },
    {
      name: "docProps/core.xml",
      text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(title)}</dc:title><dc:creator>Answerkit</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now.toISOString().replace(/\.\d+Z$/, "Z")}</dcterms:created></cp:coreProperties>`,
    },
  ];
  return zip(files.map((file) => ({ name: file.name, data: Buffer.from(file.text, "utf8") })), now);
}
