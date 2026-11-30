/** Copy for the More menu rows: navigation actions, and Creator draft prompts per region. */
export const en = {
  install: 'Browse other plugins',
  'group.views': 'Views',
  'group.plugins': 'Plugins',
  create: 'Create your plugin',
  'createPrompt.sidebar': 'Create a PCS plugin with a left sidebar entry.',
  'createPrompt.conversation': 'Create a PCS conversation view plugin.',
  'createPrompt.rightbar': 'Create a PCS plugin with a right sidebar entry.',
} as const

/** Chinese counterpart of the entry-customization dictionary. */
export const zh: Record<keyof typeof en, string> = {
  install: '浏览更多插件',
  'group.views': '视图',
  'group.plugins': '插件',
  create: '创建你的插件',
  'createPrompt.sidebar': '创建一个带左侧栏入口的 PCS 插件。',
  'createPrompt.conversation': '创建一个 PCS 会话视图插件。',
  'createPrompt.rightbar': '创建一个带右侧栏入口的 PCS 插件。',
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'install': '他のプラグインを探す',
  'group.views': 'ビュー',
  'group.plugins': 'プラグイン',
  'create': 'プラグインを作成',
  'createPrompt.sidebar': '左サイドバーにエントリを持つ PCS プラグインを作成します。',
  'createPrompt.conversation': 'PCS 会話ビュープラグインを作成します。',
  'createPrompt.rightbar': '右サイドバーにエントリを持つ PCS プラグインを作成します。',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  install: 'Explorar otros complementos',
  'group.views': 'Vistas',
  'group.plugins': 'Complementos',
  create: 'Crea tu complemento',
  'createPrompt.sidebar': 'Cree un complemento PCS con una entrada en la barra lateral izquierda.',
  'createPrompt.conversation': 'Cree un complemento de vista de conversación PCS.',
  'createPrompt.rightbar': 'Cree un complemento PCS con una entrada en la barra lateral derecha.',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  install: "Parcourir d'autres plugins",
  'group.views': 'Vues',
  'group.plugins': 'Plugins',
  create: 'Créez votre plugin',
  'createPrompt.sidebar': 'Créez un plugin PCS avec une entrée dans la barre latérale gauche.',
  'createPrompt.conversation': "Créez un plugin d'affichage de conversation PCS.",
  'createPrompt.rightbar': 'Créez un plugin PCS avec une entrée dans la barre latérale droite.',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  install: 'Durchsuchen Sie andere Plugins',
  'group.views': 'Ansichten',
  'group.plugins': 'Plugins',
  create: 'Erstellen Sie Ihr Plugin',
  'createPrompt.sidebar': 'Erstellen Sie ein PCS-Plugin mit einem Eintrag in der linken Seitenleiste.',
  'createPrompt.conversation': 'Erstellen Sie ein PCS-Plugin für die Konversationsansicht.',
  'createPrompt.rightbar': 'Erstellen Sie ein PCS-Plugin mit einem Eintrag in der rechten Seitenleiste.',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  install: 'Просмотрите другие плагины',
  'group.views': 'Виды',
  'group.plugins': 'Плагины',
  create: 'Создайте свой плагин',
  'createPrompt.sidebar': 'Создайте плагин PCS с записью на левой боковой панели.',
  'createPrompt.conversation': 'Создайте плагин просмотра диалога PCS.',
  'createPrompt.rightbar': 'Создайте плагин PCS с записью на правой боковой панели.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  install: 'Procure outros plug-ins',
  'group.views': 'Vistas',
  'group.plugins': 'Plug-ins',
  create: 'Crie seu plug-in',
  'createPrompt.sidebar': 'Crie um plug-in PCS com uma entrada na barra lateral esquerda.',
  'createPrompt.conversation': 'Crie um plug-in de visualização de conversa PCS.',
  'createPrompt.rightbar': 'Crie um plug-in PCS com uma entrada na barra lateral direita.',
} satisfies Record<keyof typeof en, string>
