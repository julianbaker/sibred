// family fork: when the names show on the photo in the viewer (owner 2026-11-30). No button: with a mouse they
// show while the pointer is over the photo and go when it leaves; on a touch screen a tap on the photo shows them
// and they go again by themselves after a few seconds (or on the next tap). So a photo is seen as it is until
// you reach for it.

/** How long the names stay after a tap on a touch screen. */
const TOUCH_TIMEOUT = 4000;

class FaceNamesState {
  shown = $state(false);
  /** Something of theirs is open (the Who-is-this panel): don't take the names away underneath it. */
  #held = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** The mouse came over the photo, or left it. */
  hover(over: boolean) {
    if (over === this.shown) {
      return;
    }
    clearTimeout(this.#timer);
    this.shown = over;
  }

  /** A tap on the photo on a touch screen: show for a while, or hide if they're showing. */
  tap() {
    clearTimeout(this.#timer);
    this.shown = !this.shown;
    if (this.shown) {
      this.#startTimer();
    }
  }

  /** A name was tapped: keep them up while its panel is open, then start counting again. */
  hold(held: boolean) {
    this.#held = held;
    clearTimeout(this.#timer);
    if (!held && this.shown && !canHover()) {
      this.#startTimer();
    }
  }

  /** Something on the photo was just tapped: on a touch screen, count the few seconds from now. */
  keep() {
    if (this.shown && !canHover()) {
      clearTimeout(this.#timer);
      this.#startTimer();
    }
  }

  hide() {
    clearTimeout(this.#timer);
    this.shown = false;
  }

  #startTimer() {
    this.#timer = setTimeout(() => {
      if (!this.#held) {
        this.shown = false;
      }
    }, TOUCH_TIMEOUT);
  }
}

/** A device with a real pointer that can rest over things (a mouse or trackpad), as opposed to a touch screen. */
export const canHover = () => globalThis.matchMedia?.('(hover: hover) and (pointer: fine)').matches ?? false;

export const faceNamesState = new FaceNamesState();
