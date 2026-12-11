export default {
    label: 'Маркетплейсы',
    icon: 'carbon:shopping-cart',
    form: 'system',
    container: true,
    rootBossOnly: true,
    allowTypes: '$module $mcp',
    mainTreeChildren: ['$module', '$mcp'],
    excludeFromDistro: true,
};
