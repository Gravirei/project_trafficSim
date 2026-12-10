'use client';

import type { ReactNode } from 'react';

/**
 * The smallest markdown that covers what the assistant and the briefings
 * write: paragraphs, bullet and numbered lists, bold, and inline code.
 *
 * It renders text as text. Nothing that arrives from the model or the database
 * is ever turned into markup, so a junction name or an alert title cannot
 * become an element.
 */
export function renderMarkdown(text: string): ReactNode[] {
  const inline = (line: string, key: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={`${key}-${index}`}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return <code key={`${key}-${index}`}>{part.slice(1, -1)}</code>;
      }
      return <span key={`${key}-${index}`}>{part}</span>;
    });

  const nodes: ReactNode[] = [];
  const lines = text.split('\n');
  let bullets: string[] = [];

  const flush = (key: string) => {
    if (bullets.length === 0) return;
    nodes.push(
      <ul key={key}>
        {bullets.map((item, index) => (
          <li key={`${key}-${index}`}>{inline(item, `${key}-${index}`)}</li>
        ))}
      </ul>
    );
    bullets = [];
  };

  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line === '') {
      flush(`b${index}`);
      return;
    }
    const heading = line.match(/^#{1,3}\s+(.*)$/);
    if (heading) {
      flush(`b${index}`);
      nodes.push(<h3 key={`h${index}`}>{inline(heading[1], `h${index}`)}</h3>);
      return;
    }
    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      bullets.push(bullet[1]);
      return;
    }
    flush(`b${index}`);
    nodes.push(<p key={`p${index}`}>{inline(line, `p${index}`)}</p>);
  });
  flush('bend');
  return nodes;
}
