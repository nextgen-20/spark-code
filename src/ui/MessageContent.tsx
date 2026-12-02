import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'paragraph'; text: string };

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue',
  'import', 'export', 'from', 'default', 'async', 'await', 'try', 'catch', 'finally', 'throw', 'new', 'class',
  'extends', 'implements', 'interface', 'type', 'enum', 'true', 'false', 'null', 'undefined', 'void', 'typeof',
  'def', 'elif', 'pass', 'None', 'True', 'False', 'public', 'private', 'readonly',
]);

function highlightLine(line: string, lang: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const lowerLang = lang.toLowerCase();
  const isHtml = lowerLang === 'html' || lowerLang === 'xml' || lowerLang === 'svg';
  const pattern = isHtml
    ? /(<!--[\s\S]*?-->|<\/?[a-zA-Z0-9-]+|"[^"]*"|'[^']*'|\b\d+(?:\.\d+)?\b)/g
    : /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > last) tokens.push(line.slice(last, match.index));
    const tok = match[0];
    let cls = '';
    if (tok.startsWith('//') || tok.startsWith('<!--') || (lowerLang === 'python' || lowerLang === 'py' || lowerLang === 'sh' || lowerLang === 'bash') && tok.startsWith('#')) {
      cls = 'tok-comment';
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      cls = 'tok-string';
    } else if (isHtml && tok.startsWith('<')) {
      cls = 'tok-tag';
    } else if (/^\d/.test(tok)) {
      cls = 'tok-number';
    } else if (KEYWORDS.has(tok)) {
      cls = 'tok-keyword';
    }
    tokens.push(cls ? <span key={key++} className={cls}>{tok}</span> : tok);
    last = pattern.lastIndex;
  }
  if (last < line.length) tokens.push(line.slice(last));
  return tokens.length ? tokens : [''];
}

function renderInline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push(<code key={key++} className="inline-code">{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push(<strong key={key++}>{tok.slice(2, -2)}</strong>);
    } else {
      const linkMatch = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
      if (linkMatch) {
        out.push(<a key={key++} href={linkMatch[2]} target="_blank" rel="noreferrer">{linkMatch[1]}</a>);
      } else {
        out.push(tok);
      }
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function parseMarkdown(raw: string): Block[] {
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || 'text';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/.test(lines[i]) : /^\s*[-*]\s+/.test(lines[i]))) {
        items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    const paraLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }
  return blocks;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  const codeLines = code.split('\n');
  return (
    <div className="code-block">
      <div className="code-block-head">
        <span>{lang || 'text'}</span>
        <button type="button" className="code-copy-btn" onClick={copy}>
          {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
        </button>
      </div>
      <pre>
        <code>
          {codeLines.map((line, idx) => (
            <React.Fragment key={idx}>
              {highlightLine(line, lang)}
              {idx < codeLines.length - 1 ? '\n' : ''}
            </React.Fragment>
          ))}
        </code>
      </pre>
    </div>
  );
}

export default function MessageContent({ content }: { content: string }) {
  const blocks = parseMarkdown(content);
  return (
    <div className="message-content">
      {blocks.map((block, idx) => {
        if (block.type === 'code') return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
        if (block.type === 'heading') {
          const Tag = block.level <= 2 ? 'h3' : 'h4';
          return <Tag key={idx} className="md-heading">{renderInline(block.text)}</Tag>;
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={idx} className="md-list">
              {block.items.map((item, ii) => <li key={ii}>{renderInline(item)}</li>)}
            </ListTag>
          );
        }
        return (
          <p key={idx} className="md-para">
            {block.text.split('\n').map((line, li, all) => (
              <React.Fragment key={li}>
                {renderInline(line)}
                {li < all.length - 1 ? <br /> : null}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
