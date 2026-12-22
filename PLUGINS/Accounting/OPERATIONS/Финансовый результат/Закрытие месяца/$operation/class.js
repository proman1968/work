export default {
    label: 'Закрытие месяца',
    icon: 'carbon:calculator-check',
    METADATA: {
        FIELDS: [
            { id: 'sum', label: 'Финансовый результат (прибыль)', type: 'money', required: true },
            { id: 'comment', label: 'Комментарий к закрытию месяца' },
        ],
        POSTINGS: [
            {
                id: 'close_profit',
                amount: 'sum',
                debit: { account: '/PLUGINS/Accounting/REGISTER/90/09' },
                credit: { account: '/PLUGINS/Accounting/REGISTER/99' },
            },
        ],
    },
}
