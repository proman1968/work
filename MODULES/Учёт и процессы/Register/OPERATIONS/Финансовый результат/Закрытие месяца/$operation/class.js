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
                debit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/90/09' },
                credit: { account: '/MODULES/Учёт и процессы/Register/REGISTER/99' },
            },
        ],
    },
}
