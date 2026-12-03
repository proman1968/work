export default {
    icon: 'iconoir:media-video',
    template: /*html*/ `
        <style>
            :host {
                background-color: black;
            }
            :host([full-height]) {
                display: flex;
                width: 100%;
                height: 100%;
                justify-content: center;
                align-items: center;
                overflow: hidden;
            }
            :host([full-height]) video {
                width: 100%;
                height: 100%;
                max-width: 100%;
                max-height: 100%;
                object-fit: contain;
            }
        </style>
        <video :src width="300" height="200" muted controls style="align-self: center;"></video>
    `,
    get src() {
        return this.$item?.url
    }
}