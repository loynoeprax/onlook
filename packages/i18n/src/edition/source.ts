import type { Edition } from './cloud.js';

export const edition: Edition = {
  brand: { 'app.name': 'SeaOtter' },
  en: {
    'menu.resetStudio': 'Reset {app}…',
    'reset.confirm.message': 'Reset {app}?',
    'reset.confirm.detail': 'This takes you through setup again. Your projects are kept. {app} will restart.',
    'settings.agentApps.description': 'Connect an app through {app} MCP to design from it.',
  },
  ja: {
    'menu.resetStudio': '{app} をリセット…',
    'reset.confirm.message': '{app} をリセットしますか？',
    'reset.confirm.detail': 'セットアップからやり直します。プロジェクトは保持されます。{app} が再起動します。',
    'settings.agentApps.description': '{app} MCP でアプリを接続すると、そのアプリからデザインできます。',
  },
  'zh-CN': {
    'menu.resetStudio': '重置 {app}…',
    'reset.confirm.message': '要重置 {app} 吗？',
    'reset.confirm.detail': '这将重新进入初始设置。现有项目会保留。{app} 将重新启动。',
    'settings.agentApps.description': '通过 {app} MCP 连接应用，即可用它来设计。',
  },
};
