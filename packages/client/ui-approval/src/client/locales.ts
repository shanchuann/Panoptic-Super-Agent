/** `approval` namespace dictionaries. */

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  waiting: '等待审批',
  submitting: '正在提交决定…',
  submitted: '已提交决定，等待执行结果',
  retry: '未能确认提交。若请求仍在，可重试。',
  unavailable: '此请求已不可操作，请查看最近的执行记录。',
  'detail.aria': '审批详情',
  escalation: '工具 {toolName} 请求越权执行',
  reject: '拒绝',
  allow: '允许',
  allowOnce: '允许一次',
  allowAlways: '始终允许',
} satisfies Record<string, string>

/** Approval dictionary key union. */
export type ApprovalKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  waiting: 'Waiting for approval',
  submitting: 'Submitting your decision…',
  submitted: 'Decision submitted. Waiting for the result.',
  retry: 'Could not confirm submission. Retry if the request is still pending.',
  unavailable: 'This request is no longer actionable. Check the latest activity.',
  'detail.aria': 'Approval details',
  escalation: 'Tool {toolName} requests privileged execution',
  reject: 'Reject',
  allow: 'Allow',
  allowOnce: 'Allow once',
  allowAlways: 'Always allow',
} satisfies Record<ApprovalKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'waiting': '承認待ち',
  submitting: '承認結果を送信しています…',
  submitted: '送信しました。実行結果を待っています。',
  retry: '送信を確認できませんでした。保留中の場合は再試行してください。',
  unavailable: 'このリクエストには回答できません。最新の実行履歴を確認してください。',
  'detail.aria': '承認の詳細',
  'escalation': 'ツール {toolName} が特権実行を要求しています',
  'reject': '拒否',
  'allow': '許可',
  'allowOnce': '1 回だけ許可',
  'allowAlways': '常に許可',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  waiting: 'Esperando aprobación',
  submitting: 'Enviando la decisión…',
  submitted: 'Decisión enviada. Esperando el resultado.',
  retry: 'No se pudo confirmar el envío. Vuelve a intentarlo si la solicitud sigue pendiente.',
  unavailable: 'Ya no puedes responder a esta solicitud. Consulta la actividad reciente.',
  'detail.aria': 'Detalles de aprobación',
  escalation: 'La herramienta {toolName} solicita ejecución privilegiada',
  reject: 'Rechazar',
  allow: 'Permitir',
  allowOnce: 'permitir una vez',
  allowAlways: 'Permitir siempre',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  waiting: "En attente d'approbation",
  submitting: 'Envoi de votre décision…',
  submitted: 'Décision envoyée. En attente du résultat.',
  retry: 'Envoi non confirmé. Réessayez si la demande est toujours en attente.',
  unavailable: 'Cette demande ne peut plus recevoir de réponse. Consultez les dernières activités.',
  'detail.aria': "Détails de l'approbation",
  escalation: "L'outil {toolName} demande une exécution privilégiée",
  reject: 'Rejeter',
  allow: 'Autoriser',
  allowOnce: 'Autoriser une fois',
  allowAlways: 'Toujours autoriser',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  waiting: 'Warten auf Genehmigung',
  submitting: 'Entscheidung wird gesendet…',
  submitted: 'Entscheidung gesendet. Warte auf das Ergebnis.',
  retry: 'Senden nicht bestätigt. Versuche es erneut, falls die Anfrage noch offen ist.',
  unavailable: 'Diese Anfrage kann nicht mehr beantwortet werden. Sieh in den jüngsten Aktivitäten nach.',
  'detail.aria': 'Einzelheiten zur Genehmigung',
  escalation: 'Tool {toolName} fordert privilegierte Ausführung an',
  reject: 'Ablehnen',
  allow: 'Erlauben',
  allowOnce: 'Einmal zulassen',
  allowAlways: 'Immer zulassen',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  waiting: 'Ожидание одобрения',
  submitting: 'Отправляем решение…',
  submitted: 'Решение отправлено. Ожидаем результата.',
  retry: 'Не удалось подтвердить отправку. Повторите попытку, если запрос ещё открыт.',
  unavailable: 'На этот запрос уже нельзя ответить. Проверьте последние действия.',
  'detail.aria': 'Детали утверждения',
  escalation: 'Инструмент {toolName} запрашивает привилегированное выполнение',
  reject: 'Отклонить',
  allow: 'Разрешить',
  allowOnce: 'Разрешить один раз',
  allowAlways: 'Всегда разрешать',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  waiting: 'Aguardando aprovação',
  submitting: 'Enviando a decisão…',
  submitted: 'Decisão enviada. Aguardando o resultado.',
  retry: 'Não foi possível confirmar o envio. Tente novamente se a solicitação ainda estiver pendente.',
  unavailable: 'Esta solicitação não aceita mais respostas. Consulte a atividade recente.',
  'detail.aria': 'Detalhes de aprovação',
  escalation: 'A ferramenta {toolName} solicita execução privilegiada',
  reject: 'Rejeitar',
  allow: 'Permitir',
  allowOnce: 'Permitir uma vez',
  allowAlways: 'Sempre permitir',
} satisfies Record<keyof typeof en, string>
