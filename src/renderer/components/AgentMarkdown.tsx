import { memo } from 'react';
import { Marked } from 'marked';
import DOMPurify from 'dompurify';

// Model output can format text but cannot load resources, navigate or create controls.
const markdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: () => '',
    image: ({ text }) => text.replaceAll('<', '&lt;'),
  },
});
const tags = [
  'p',
  'br',
  'em',
  'strong',
  'del',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
];

export const AgentMarkdown = memo(function AgentMarkdown({ text }: { text: string }) {
  const html = markdown.parse(text, { async: false });
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: [],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  return <div className="agent-markdown" dangerouslySetInnerHTML={{ __html: clean }} />;
});
