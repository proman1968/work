export default {
    label: 'Коннекторы',
    icon: 'carbon:connect',
    form: 'system',
    container: true,
    rootBossOnly: true,
    allowTypes: '$module $mcp',
    mainTreeChildren: ['$module', '$mcp'],
    excludeFromDistro: true,
};
