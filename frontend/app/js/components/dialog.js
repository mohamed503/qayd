// نافذة تأكيد بـ<dialog> أصلي (R6-0 T6): يفتحها showModal() (تركيز وإغلاق Esc وbackdrop مجانًا من المتصفح)،
// والمحتوى الداخلي حر (render يبني ما يشاء داخل panel، نموذج أو زرين). openPanel/closePanel من motion.js للحركة.
import { h, mount } from '../dom.js';
import { openPanel, closePanel } from '../motion.js';

/**
 * openDialog(render) → وعد يتحقق بما مرّره render إلى close(value) عند الإغلاق (أو undefined إن أُغلقت بـEsc/النقر خارجها).
 * render(panel, close): يملأ panel بمحتواه، ويستدعي close(value) بنفسه عند الانتهاء.
 */
export function openDialog(render) {
  return new Promise((resolve) => {
    const panel = h('div.qd-dialog-panel');
    const dlg = h('dialog.qd-dialog', {}, panel);
    document.body.appendChild(dlg);
    let closed = false;
    function close(value) {
      if (closed) return;
      closed = true;
      closePanel(panel, () => { dlg.close(); dlg.remove(); resolve(value); });
    }
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(undefined); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(undefined); });
    render(panel, close);
    dlg.showModal();
    openPanel(panel);
  });
}

/** confirmDialog({title, message, confirmLabel, cancelLabel, danger}) → true/false (false أيضاً إن أُغلقت بـEsc). */
export function confirmDialog({ title, message, confirmLabel = 'تأكيد', cancelLabel = 'إلغاء', danger = false } = {}) {
  return openDialog((panel, close) => {
    mount(panel, [
      h('h2', {}, title),
      message ? h('p.qd-muted', {}, message) : null,
      h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, cancelLabel),
        h(`button.${danger ? 'qd-btn-danger' : 'qd-btn-primary'}`, { type: 'button', on: { click: () => close(true) } }, confirmLabel),
      ),
    ]);
  }).then((v) => v === true);
}
