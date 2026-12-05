/** `sidebar` namespace dictionaries for shell controls and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'project.new': '新建工作区',
  'project.list': '工作区',
  'session.new': '新会话',
  'session.new.label': '新建会话',
  'toggle.open': '打开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'drawer.openLeft': '打开左栏',
  'drawer.closeLeft': '收起左栏',
  'theme.light': '切换到日间模式',
  'theme.dark': '切换到夜间模式',
  'panels.label': '全局面板',
  'panels.more': '更多',
  'version.copied': '版本号复制成功',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'project.new': 'New workspace',
  'project.list': 'Workspaces',
  'session.new': 'New Session',
  'session.new.label': 'New session',
  'toggle.open': 'Open sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'drawer.openLeft': 'Open left',
  'drawer.closeLeft': 'Close left',
  'theme.light': 'Switch to light mode',
  'theme.dark': 'Switch to dark mode',
  'panels.label': 'Global panels',
  'panels.more': 'More',
  'version.copied': 'Version copied',
} satisfies Record<SidebarKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'project.new': '新規ワークスペース',
  'project.list': 'ワークスペース',
  'session.new': '新規セッション',
  'session.new.label': '新規セッション',
  'toggle.open': 'サイドバーを開く',
  'toggle.collapse': 'サイドバーを折りたたむ',
  'drawer.openLeft': '左側を開く',
  'drawer.closeLeft': '左側を閉じる',
  'theme.light': 'ライトモードに切り替え',
  'theme.dark': 'ダークモードに切り替え',
  'panels.label': 'グローバルパネル',
  'panels.more': 'その他',
  'version.copied': 'バージョンをコピーしました',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'project.new': 'Nuevo espacio de trabajo',
  'project.list': 'Espacios de trabajo',
  'session.new': 'Nueva sesión',
  'session.new.label': 'Nueva sesión',
  'toggle.open': 'Abrir barra lateral',
  'toggle.collapse': 'Contraer barra lateral',
  'drawer.openLeft': 'Abrir izquierda',
  'drawer.closeLeft': 'Cerrar izquierda',
  'theme.light': 'Cambiar al modo claro',
  'theme.dark': 'Cambiar al modo oscuro',
  'panels.label': 'Paneles globales',
  'panels.more': 'Más',
  'version.copied': 'Versión copiada',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'project.new': 'Nouvel espace de travail',
  'project.list': 'Espaces de travail',
  'session.new': 'Nouvelle séance',
  'session.new.label': 'Nouvelle séance',
  'toggle.open': 'Ouvrir la barre latérale',
  'toggle.collapse': 'Réduire la barre latérale',
  'drawer.openLeft': 'Ouvrir à gauche',
  'drawer.closeLeft': 'Fermer à gauche',
  'theme.light': 'Passer au mode clair',
  'theme.dark': 'Passer au mode sombre',
  'panels.label': 'Panneaux globaux',
  'panels.more': 'Plus',
  'version.copied': 'Version copiée',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'project.new': 'Neuer Arbeitsbereich',
  'project.list': 'Arbeitsbereiche',
  'session.new': 'Neue Sitzung',
  'session.new.label': 'Neue Sitzung',
  'toggle.open': 'Seitenleiste öffnen',
  'toggle.collapse': 'Seitenleiste einklappen',
  'drawer.openLeft': 'Links öffnen',
  'drawer.closeLeft': 'Links schließen',
  'theme.light': 'Zum hellen Modus wechseln',
  'theme.dark': 'Zum dunklen Modus wechseln',
  'panels.label': 'Globale Bereiche',
  'panels.more': 'Mehr',
  'version.copied': 'Version kopiert',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'project.new': 'Новая рабочая область',
  'project.list': 'Рабочие области',
  'session.new': 'Новая сессия',
  'session.new.label': 'Новая сессия',
  'toggle.open': 'Открыть боковую панель',
  'toggle.collapse': 'Свернуть боковую панель',
  'drawer.openLeft': 'Открыть слева',
  'drawer.closeLeft': 'Закрыть слева',
  'theme.light': 'Переключить на светлый режим',
  'theme.dark': 'Переключить на тёмный режим',
  'panels.label': 'Глобальные панели',
  'panels.more': 'Ещё',
  'version.copied': 'Версия скопирована',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'project.new': 'Novo espaço de trabalho',
  'project.list': 'Espaços de trabalho',
  'session.new': 'Nova sessão',
  'session.new.label': 'Nova sessão',
  'toggle.open': 'Abrir barra lateral',
  'toggle.collapse': 'Recolher barra lateral',
  'drawer.openLeft': 'Abrir à esquerda',
  'drawer.closeLeft': 'Fechar à esquerda',
  'theme.light': 'Alternar para o modo claro',
  'theme.dark': 'Alternar para o modo escuro',
  'panels.label': 'Painéis globais',
  'panels.more': 'Mais',
  'version.copied': 'Versão copiada',
} satisfies Record<keyof typeof en, string>
