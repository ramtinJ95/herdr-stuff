// A shot in a dialog over the window, or two compared with a slider: the older one left of the slider, the newer one
// right of it. A shot shown alone steps through the others of its list with ← →; two compared move the slider with
// them, and `b` flips between all of one and all of the other, which finds a small change faster than the slider.

import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, settings, theme } from "herdr";
import { clock, dayLabel } from "./timeline.js";
import { icon } from "./draw.js";

const STEP = 0.05;
const PAD = 24;
/** Room above the pictures for the shots' times and titles. */
const LABELS = 26;
/** Room under a shot shown alone for its note: three lines at most, the rest cut. */
const NOTE = 62;
const clamp01 = (n) => Math.min(1, Math.max(0, n));
const aspectOf = (shot) => (shot.size !== null && shot.size?.h > 0 ? shot.size.w / shot.size.h : 16 / 10);

/** The dialog's state and drawing. main.js makes one when the mod is opened with `compare` in its props. */
export class Compare {
  constructor(cx) {
    const { compare, overlay } = props();
    this.overlay = overlay;
    /** Two shots, oldest first, to compare; or one, shown alone, out of `list` at `index`. */
    this.pair = compare.shots.length === 2 ? compare.shots : null;
    this.list = compare.list ?? compare.shots;
    this.index = Math.max(0, compare.index ?? 0);
    this.x = 0.5;
    this.swapped = false;
    this.dragging = false;
    /** The body's size in layout px, once it has been laid out. */
    this.area = null;
    this.handle = cx.focus_handle();
    cx.timer.after(0, () => this.handle.focus());
  }

  sides() {
    const [a, b] = this.pair;
    return this.swapped ? [b, a] : [a, b];
  }

  key(e, cx) {
    const k = e.keystroke;
    if (this.pair === null && (k === "left" || k === "right")) this.index = Math.min(this.list.length - 1, Math.max(0, this.index + (k === "left" ? -1 : 1)));
    else if (k === "left") this.x = clamp01(this.x - STEP);
    else if (k === "right") this.x = clamp01(this.x + STEP);
    else if (k === "b" && this.pair !== null) this.x = this.x >= 0.5 ? 0 : 1;
    else if (k === "s" && this.pair !== null) this.swapped = !this.swapped;
    else if (k === "escape" || k === "q") return void closeOverlay(this.overlay);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  slide(e, cx) {
    if (e.local_position === undefined || e.bounds === undefined || e.bounds.width <= 0) return;
    this.x = clamp01(e.local_position.x / e.bounds.width);
    cx.notify();
  }

  render() {
    const t = theme();
    const zoom = Number(settings().zoom ?? 1);
    const button = (id, name, tip, act) => div().id(id).cursor_pointer().p(6).rounded(6).tooltip(tip)
      .hover((el) => el.bg(t.hover)).on_click((_e, cx) => act(cx)).child(icon(name, 15, t.muted));
    const when = (s) => `${dayLabel(s.at, Date.now())} ${clock(s.at)}`;
    let title, subtitle;
    if (this.pair === null) {
      const shot = this.list[this.index];
      title = shot.title;
      subtitle = [when(shot), this.list.length > 1 ? `${this.index + 1} of ${this.list.length} · ← →` : null].filter(Boolean).join(" · ");
    } else {
      title = "Compare";
      subtitle = "Drag the slider or ← →, b flips between them, s swaps them";
    }
    const header = h_flex().flex_none().px(16).py(10).gap(12).border_b(1).border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(14).truncate().child(title))
        .child(div().text_size(12).text_color(t.dim).truncate().child(subtitle)))
      .when(this.pair !== null, (el) => el.child(button("swap", "swap", "Swap them (s)", (cx) => { this.swapped = !this.swapped; cx.notify(); })))
      .child(button("close", "close", "Close (Esc)", () => closeOverlay(this.overlay)));

    let body = null;
    if (this.area !== null) {
      const room = { w: this.area.width - PAD * 2, h: this.area.height - PAD * 2 - LABELS };
      body = this.pair === null ? this.single(t, room) : this.slider(t, room, when);
    }
    return v_flex().id("compare").track_focus(this.handle).size_full().bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(header)
      .child(div().id("compare-area").flex_1().min_h(0).flex().items_center().justify_center()
        .on_size_change((size, cx) => {
          this.area = { width: size.width / zoom, height: size.height / zoom };
          cx.notify();
        })
        .when(body !== null, (el) => el.child(body)));
  }

  single(t, room) {
    const shot = this.list[this.index];
    const aspect = aspectOf(shot);
    const note = shot.note !== "";
    const w = Math.max(0, Math.min(room.w, (room.h + LABELS - (note ? NOTE : 0)) * aspect));
    return v_flex().gap(8).w(w)
      .child(div().w(w).h(w / aspect).rounded(6).overflow_hidden().border(1).border_color(t.border).child(image(shot.image).w(w).h(w / aspect)))
      .when(note, (el) => el.child(div().max_h(NOTE - 8).overflow_hidden().text_color(t.muted).child(shot.note)));
  }

  /**
   * Both shots at one width, from the top left, so a page that grew taller still lines up where it did not change;
   * the box is as tall as the taller of them.
   */
  slider(t, room, when) {
    const [before, after] = this.sides();
    const aspects = [aspectOf(before), aspectOf(after)];
    const w = Math.max(0, Math.min(room.w, room.h * Math.min(...aspects)));
    const [hb, ha] = aspects.map((a) => w / a);
    const h = Math.max(hb, ha);
    const at = this.x * w;
    // With the slider at an end (b), only one shot shows: the other's label dims.
    const hidden = this.x === 0 ? "left" : this.x === 1 ? "right" : null;
    const label = (shot, side) => h_flex().gap(6).min_w(0).when(side === "right", (el) => el.justify_end()).when(hidden === side, (el) => el.opacity(0.35))
      .child(div().flex_none().px(6).py(1).rounded(4).bg(t.raised).text_size(11).text_color(t.muted).child(when(shot)))
      .child(div().truncate().text_size(12).child(shot.title));
    const box = div().id("compare-box").relative().w(w).h(h).rounded(6).overflow_hidden().border(1).border_color(t.border).bg(t.raised).cursor_pointer()
      .on_mouse_down("left", (e, cx) => {
        this.dragging = true;
        this.slide(e, cx);
        cx.stop_propagation();
      })
      .on_window_mouse_move((e, cx) => {
        if (!this.dragging) return;
        if (e.pressed_button !== "left") {
          this.dragging = false;
          return;
        }
        this.slide(e, cx);
      })
      .on_window_mouse_up("left", () => {
        this.dragging = false;
      })
      .child(image(after.image).absolute().top(0).left(0).w(w).h(ha))
      .child(div().absolute().top(0).left(0).w(at).h(h).overflow_hidden().child(image(before.image).absolute().top(0).left(0).w(w).h(hb)))
      // White on a dark edge: the line has to show on a white page and on a black one, whatever the theme.
      // At either end (b flips there) the line and handle stay inside the box, which clips them.
      .child(div().absolute().top(0).left(Math.min(w - 4, Math.max(0, at - 2))).w(4).h(h).bg("#00000080").child(div().ml(1).w(2).h_full().bg("#ffffff")))
      .child(div().absolute().top(h / 2 - 15).left(Math.min(w - 30, Math.max(0, at - 15))).size(30).rounded(15).bg("#ffffff").border(1).border_color("#00000080").shadow_md()
        .flex().items_center().justify_center().child(icon("slide", 16, "#1f2328")));
    return v_flex().gap(8).w(w)
      .child(h_flex().h(LABELS - 8).gap(16).child(div().flex_1().min_w(0).child(label(before, "left"))).child(div().flex_1().min_w(0).child(label(after, "right"))))
      .child(box);
  }
}
