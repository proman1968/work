export default {
  icon: 'carbon:task',
  label: 'Задачи',
  title: 'Мои задачи',
  description: 'Активные и закреплённые задачи по всем вашим точкам и регулярные расписания',
  order: 0,
  hidden: true,
  allowSave: false,
  allowTools: false,
  component: {
    imports: '/$server/$folder/lib/task-feed/task-feed.js',
    template: /*html*/`
      <style>
        :host {
          @apply --vertical;
          @apply --flex;
          min-height: 0;
          padding: 12px 14px;
          box-sizing: border-box;
          background: var(--content-background);
          color: var(--content-color);
          overflow: hidden;
        }
        work-task-feed {
          min-height: 0;
          overflow: hidden;
        }
      </style>
      <work-task-feed></work-task-feed>
    `,
  },
};
