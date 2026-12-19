import account from '../locales/en/account.json' with { type: 'json' };
import teams from '../locales/en/teams.json' with { type: 'json' };
import jaAccount from '../locales/ja/account.json' with { type: 'json' };
import jaTeams from '../locales/ja/teams.json' with { type: 'json' };
import zhAccount from '../locales/zh-CN/account.json' with { type: 'json' };
import zhTeams from '../locales/zh-CN/teams.json' with { type: 'json' };

export type EditionKey =
  | keyof typeof account
  | keyof typeof teams
  | 'chat.connection.missing.body'
  | 'chat.tipsPill.label'
  | 'menu.resetStudio'
  | 'rail.logoMenu.label'
  | 'rail.mark'
  | 'reset.confirm.message'
  | 'reset.confirm.detail'
  | 'reset.failed.message'
  | 'reset.failed.detail'
  | 'settings.agentApps.description'
  | 'settings.agentApps.noServer'
  | 'settings.agentApps.approved.description'
  | 'settings.agentApps.approved.line'
  | 'settings.agentApps.approved.selfNamed'
  | 'tour.label'
  | 'update.move.message'
  | 'update.move.detail';

export interface Edition {
  /** Applies in every language: a product name is never translated. */
  brand: { 'app.name'?: string };
  en: Partial<Record<EditionKey, string>>;
  ja: Partial<Record<EditionKey, string>>;
  'zh-CN': Partial<Record<EditionKey, string>>;
}

export const edition: Edition = { brand: {}, en: { ...account, ...teams }, ja: { ...jaAccount, ...jaTeams }, 'zh-CN': { ...zhAccount, ...zhTeams } };
