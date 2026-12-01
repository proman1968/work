ODA({
  is: 'oda-calendar-event-form',
  imports: '~/lib//calendar-form.js',
  extends: 'calendar-form'
});
export default {
  component: {
    allowSave: true,
    fileControl: 'oda-calendar-event-form'
  }
};
