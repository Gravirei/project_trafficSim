/**
 * Display text belongs in the message files, not in the components.
 *
 * The rule covers what a reader sees: JSX text, the attributes that carry
 * words (placeholder, title, aria-label, label, alt…), the object fields that
 * name things (label, title, hint, message…), and the text handed to
 * confirm(), prompt() and alert(). Anything without a letter — punctuation,
 * symbols, numbers — passes, as do the few values that are the same in every
 * language.
 */

const DISPLAY_ATTRIBUTES = new Set([
  'placeholder',
  'title',
  'label',
  'alt',
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-valuetext',
]);

const DISPLAY_PROPERTIES = new Set([
  'label',
  'title',
  'hint',
  'message',
  'text',
  'placeholder',
  'description',
  'tooltip',
  'emptyText',
  'doneNote',
  'verb',
  'subtitle',
  'ariaLabel',
]);

const DISPLAY_CALLS = new Set(['confirm', 'prompt', 'alert']);

/** Words that are the same in every language: acronyms, the brand, a key glyph. */
const ALLOWED_VALUES = new Set([
  'AI',
  'CNG',
  'GREENWAVE',
  'Greenwave',
  'Ctrl',
  'J',
  'K',
  '⌘K',
  'M',
  'E',
  'N',
]);

const HAS_LETTER = /\p{L}/u;

function displayText(value) {
  const text = String(value).trim();
  if (text === '' || !HAS_LETTER.test(text)) return null;
  if (ALLOWED_VALUES.has(text)) return null;
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

function literalText(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') {
    return node.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ');
  }
  return null;
}

const plugin = {
  rules: {
    'no-literal-string': {
      meta: {
        type: 'problem',
        docs: { description: 'Display text must come from the message files.' },
        schema: [],
        messages: {
          jsxText: 'Display text must come from the message files: "{{text}}".',
          attribute: 'The {{name}} attribute must come from the message files: "{{text}}".',
          property: 'The {{name}} field must come from the message files: "{{text}}".',
          call: 'The text given to {{name}}() must come from the message files: "{{text}}".',
        },
      },
      create(context) {
        const report = (node, messageId, name, text) =>
          context.report({ node, messageId, data: { name, text } });

        return {
          JSXText(node) {
            const text = displayText(node.value);
            if (text) report(node, 'jsxText', '', text);
          },

          JSXAttribute(node) {
            const name = node.name?.name;
            if (typeof name !== 'string' || !DISPLAY_ATTRIBUTES.has(name)) return;
            const value = node.value;
            if (!value) return;
            const raw =
              value.type === 'JSXExpressionContainer'
                ? literalText(value.expression)
                : literalText(value);
            const text = raw === null ? null : displayText(raw);
            if (text) report(node, 'attribute', name, text);
          },

          Property(node) {
            const key = node.key;
            if (key.type !== 'Identifier' || !DISPLAY_PROPERTIES.has(key.name)) return;
            const raw = literalText(node.value);
            const text = raw === null ? null : displayText(raw);
            if (text) report(node, 'property', key.name, text);
          },

          CallExpression(node) {
            const callee = node.callee;
            if (callee.type !== 'Identifier' || !DISPLAY_CALLS.has(callee.name)) return;
            const raw = literalText(node.arguments[0]);
            const text = raw === null ? null : displayText(raw);
            if (text) report(node, 'call', callee.name, text);
          },
        };
      },
    },
  },
};

export default plugin;
