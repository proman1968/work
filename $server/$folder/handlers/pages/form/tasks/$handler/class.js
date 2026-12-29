export default {
  icon: 'carbon:task',
  label: 'Задачи',
  title: 'Мои задачи',
  description: 'Активные и закреплённые задачи: все точки и расписания или одна точка (вкладка группы «Задачи»)',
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
      <work-task-feed :point-path="pointPath" :point-label="pointLabel"></work-task-feed>
    `,
    pointPath: '',
    pointLabel: '',
    _queryPoint() {
      try {
        return new URLSearchParams(location.search).get('point') || '';
      }
      catch {
        return '';
      }
    },
    _applyTaskPoint(nav = {}) {
      const pick = (...vals) => {
        for (const v of vals) {
          const s = String(v ?? '').trim();
          if (s)
            return s;
        }
        return '';
      };
      const pointPath = pick(nav.pointPath, nav.point, this._queryPoint(), this.pointPath);
      const samePoint = pointPath === this.pointPath;
      const labelFallback = pointPath ? (this.$item?.DATA?.label || this.$item?.label || '') : '';
      const pointLabel = pick(labelFallback, samePoint ? this.pointLabel : '');
      const changed = pointPath !== this.pointPath || pointLabel !== this.pointLabel;
      if (changed) {
        this.pointPath = pointPath;
        this.pointLabel = pointLabel;
      }
      return changed;
    },
    _applyNavFields(nav) {
      this._applyTaskPoint(nav || {});
    },
    _refreshFeed() {
      this.async?.(() => this.$('work-task-feed')?.refresh?.(), 0);
    },
    applyNav(nav) {
      if (this._applyTaskPoint(nav || {}))
        this._refreshFeed();
    },
    attached() {
      if (this._applyTaskPoint(this._initialNav || {}))
        this._refreshFeed();
    },
  },
};
