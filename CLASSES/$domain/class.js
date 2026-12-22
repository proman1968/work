export default {
    label: 'Классы',
    icon: 'carbon:catalog',
    rootSection: true,
    showTreeCount: true,
    container: true,
    rootBossOnly: true,
    createBossOnly: true,
    dataClassesContainer: true,
    allowTypes: '$catalog $virtual $struct $operation $register $account',
    mainTreeChildren: ['$folder', '$catalog', '$virtual', '$struct', '$operation', '$register', '$account'],
};
