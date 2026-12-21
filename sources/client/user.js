import { $class } from './class.js';

/** Отображаемое имя пользователя: реальное ФИО, если оно есть, иначе полный e-mail. */
export function userDisplayLabel(user) {
    const d = user?.DATA || {};
    if (d.usersContainer === true)
        return String(d.label || user?.name || '');
    const email = String(d.email || '').trim();
    const local = email.includes('@') ? email.slice(0, email.indexOf('@')) : '';
    const s = (v) => String(v || '').trim();
    const label = s(d.label);
    const name = s(d.name);
    const surname = s(d.surname);
    const patronymic = s(d.patronymic);
    const anonymous = (v) => {
        if (!v)
            return true;
        const low = v.toLowerCase();
        if (low === 'пользователь')
            return true;
        if (email && low === email.toLowerCase())
            return true;
        if (local && low === local.toLowerCase())
            return true;
        return false;
    };
    if (surname || patronymic) {
        if (label && !anonymous(label))
            return label;
        const fio = [surname, name, patronymic].filter(Boolean).join(' ').trim();
        return fio || email || label || name || String(user?.id || '');
    }
    if (!anonymous(label))
        return label;
    if (!anonymous(name))
        return name;
    return email || label || name || String(user?.id || user?.path || '');
}

export class $user extends $class{
    get label() {
        return userDisplayLabel(this);
    }
    get online(){
        return Boolean(this.DATA?.online);
    }
    get iconColor(){
        if(this.icon[0] === '@'){
            let id = this.id;
            let hash = 0;
            for (let i = 0; i < id.length; i++) {
                hash = id.charCodeAt(i) + ((hash << 5) - hash);
            }
            // Преобразуем хэш в HEX цвет
            let color = '#';
            for (let i = 0; i < 3; i++) {
                const value = (hash >> (i * 8)) & 0xFF;
                color += value.toString(16).padStart(2, '0');
            }
            return color;
        }
        return '';
    }
}

$user.LISTS = [...$class.LISTS, 'online'];
