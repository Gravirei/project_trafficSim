import { z } from 'zod';
import { UserModel, type Locale, type ThemeMode } from '../../../models/user.model';
import { ToolError, objectSchema, type ToolDefinition, type ToolOutput } from './types';

/**
 * The reader's own language and theme.
 *
 * These are the only settings the assistant may change outright: they touch
 * nobody but the person reading, and one press takes them back. So there is no
 * card to approve — the server validates what the model asked for, the panel
 * applies it, and the client saves it for the account.
 */

export const LANGUAGES: Array<{ code: Locale; nativeName: string }> = [
  { code: 'en', nativeName: 'English' },
  { code: 'ja', nativeName: '日本語' },
  { code: 'zh', nativeName: '中文' },
  { code: 'ko', nativeName: '한국어' },
];

export const THEMES: ThemeMode[] = ['dark', 'light', 'system'];

/**
 * The words that make these tools relevant, in every language the console
 * speaks. A request the model cannot see a tool for is a request it answers
 * without one, which is how "한국어로 바꿔줘" used to get a promise instead of
 * a change.
 */
const KEYWORDS = [
  'theme',
  'dark',
  'light',
  'mode',
  'language',
  '언어',
  '테마',
  '다크',
  '라이트',
  '言語',
  'テーマ',
  'ダーク',
  'ライト',
  '语言',
  '主题',
  '深色',
  '浅色',
  'English',
  'Japanese',
  'Chinese',
  'Korean',
  '日本語',
  '中文',
  '한국어',
];

const showPreferencesTool: ToolDefinition = {
  name: 'show_preferences',
  description:
    'Shows the language and theme options as buttons the person can press. Use it when they ask what languages or themes there are, or which one they are on. Pressing a button applies it at once, so this is also the way to offer a choice rather than pick one for them.',
  schema: z.object({}).strict(),
  parameters: objectSchema({}),
  readOnly: true,
  group: 'settings',
  keywords: KEYWORDS,
  async run(ctx): Promise<ToolOutput> {
    const saved = await UserModel.preferences(ctx.userId);
    // What the reader is looking at now, which is not always what was saved:
    // a browser that has not signed in yet keeps its own setting.
    const current = {
      locale: ctx.locale ?? saved.locale ?? 'en',
      theme: ctx.theme ?? saved.theme ?? 'dark',
    };
    return {
      card: {
        type: 'preferences',
        payload: { languages: LANGUAGES, themes: THEMES, current },
      },
      languages: LANGUAGES.map((language) => `${language.code} (${language.nativeName})`).join(
        ', '
      ),
      themes: THEMES.join(', '),
      current,
    };
  },
};

const setPreferencesTool: ToolDefinition = {
  name: 'set_preferences',
  description:
    'Changes the language and/or the theme of the console for the person reading it, at once. ' +
    'language: en = English, ja = Japanese (日本語), zh = Chinese (中文), ko = Korean (한국어). ' +
    'theme: dark, light, or system to follow the operating system. ' +
    'Name only what they asked to change; the other stays as it is.',
  schema: z
    .object({
      language: z.enum(['en', 'ja', 'zh', 'ko']).optional(),
      theme: z.enum(['dark', 'light', 'system']).optional(),
    })
    .strict(),
  parameters: objectSchema({
    language: {
      type: 'string',
      enum: ['en', 'ja', 'zh', 'ko'],
      description:
        'en = English, ja = Japanese (日本語), zh = Chinese (中文), ko = Korean (한국어).',
    },
    theme: {
      type: 'string',
      enum: ['dark', 'light', 'system'],
      description: 'dark, light, or system to follow the operating system.',
    },
  }),
  // Not read-only in what it does, but it changes the reader's own display and
  // never the network, so it stays available when autonomy is off — that
  // switch governs what the AI may do to the city, not to the screen.
  readOnly: true,
  group: 'settings',
  keywords: KEYWORDS,
  async run(_ctx, args): Promise<ToolOutput> {
    if (!args.language && !args.theme) {
      throw new ToolError('Name a language, a theme, or both.');
    }
    return {
      preferences: {
        ...(args.language ? { locale: args.language } : {}),
        ...(args.theme ? { theme: args.theme } : {}),
      },
    };
  },
};

export const SETTINGS_TOOLS: ToolDefinition[] = [showPreferencesTool, setPreferencesTool];
