/**
 * The picture on the membership card: the mark of the program, larger than the card, on 320 × 200 points. iOS and Android draw
 * the same, see MemberCard there; the colours are in paper.css.
 */
export const MEMBER_ART = {
  letter: 'M272-34h90v300h-240v-150h90v60h60z',
  dot: 'M122-34h90v90h-90z',
};

/** Inside of the svg element. Gradients need ids, and there is one card on a page. */
export const memberArt = (): string =>
  `<defs><linearGradient id="member-letter" x2="1" y2="1"><stop class="hi"/><stop offset=".42" class="lo"/><stop offset=".74" class="half"/><stop offset="1" class="end"/></linearGradient><linearGradient id="member-dot" x2="1" y2="1"><stop class="from"/><stop offset=".45" class="mid"/><stop offset="1" class="to"/></linearGradient></defs><path class="letter" d="${MEMBER_ART.letter}"/><path class="dot" d="${MEMBER_ART.dot}"/>`;
