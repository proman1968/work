export default {
    label: 'Данные',
    icon: 'carbon:data-base',
    form: 'system',
    container: true,
    rootBossOnly: true,
    allowTypes: '$module $mcp',
    mainTreeChildren: ['$module', '$mcp'],
    excludeFromDistro: true,
};
