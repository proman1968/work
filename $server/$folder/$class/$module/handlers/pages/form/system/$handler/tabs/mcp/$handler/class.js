export default {
    label: 'Сервисы и MCP',
    icon: 'carbon:plug',
    order: 5,
    tag: 'work-mcp-manager',
    allowUse($context) {
        return Boolean($context?.DATA?.mcp || $context?.DATA?.SCHEMA);
    },
};
