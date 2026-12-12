/**
 * form/turnovers — Экран 3 ODANT: Двухпанельные Обороты счёта (`db_turnovers`).
 */
import postingsMod from '../../postings/$handler/class.js';
const postingsProto = postingsMod?.component || {};
const proto = Object.defineProperties({}, Object.getOwnPropertyDescriptors(postingsProto));
proto.mode = 'turnovers';
export default {
  icon: 'odant:calendar',
  label: 'Обороты',
  service: true,
  order: 1,
  mode: 'turnovers',
  consultantHint: 'Проанализируй корреспонденции счёта и обороты в разрезе аналитик (субконто).',
  component: proto
};
