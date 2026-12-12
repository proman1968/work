/**
 * form/analysis — Экран 2 ODANT: Анализ счёта в разрезе аналитик (`db_sheet`).
 */
import postingsMod from '../../postings/$handler/class.js';
const postingsProto = postingsMod?.component || {};
const proto = Object.defineProperties({}, Object.getOwnPropertyDescriptors(postingsProto));
proto.mode = 'analysis';
export default {
  icon: 'odant:grid',
  label: 'Анализ',
  service: true,
  order: 2,
  mode: 'analysis',
  consultantHint: 'Проанализируй движения и остатки счёта по аналитикам.',
  component: proto
};
