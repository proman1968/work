export default {
    form: 'file',
    $public: {
        form: 'file',
    },
    opensInBottomTabs: true,
    workspaceGroup: { key: 'files', label: 'Файлы', color: '#d97706', icon: 'carbon:document-multiple', order: 50 },
    textExtensions: [
        'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts',
        'json', 'json5', 'txt', 'text', 'log',
        'html', 'htm', 'vue', 'xhtml', 'css', 'scss', 'sass', 'less',
        'xml', 'xsl', 'xslt', 'svg', 'xq', 'xquery',
        'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties',
        'py', 'md', 'markdown', 'rst', 'tex', 'task', 'logs', 'chat', 'skill',
        'csv', 'tsv', 'sql', 'sh', 'bash', 'ps1', 'bat', 'cmd',
        'graphql', 'gql', 'env', 'gitignore', 'dockerfile', 'diff', 'patch',
    ],
    editorModes: {
        js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
        ts: 'javascript', tsx: 'javascript', mts: 'javascript', cts: 'javascript',
        json: 'json', json5: 'json',
        css: 'css', scss: 'css', sass: 'css', less: 'css',
        html: 'html', htm: 'html', vue: 'html', xhtml: 'html',
        svg: 'svg',
        md: 'markdown', markdown: 'markdown',
        xml: 'xml', xsl: 'xml', xslt: 'xml',
        xq: 'xquery', xquery: 'xquery',
    },
}
