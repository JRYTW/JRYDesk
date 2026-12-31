/** The picture of an account, else its first letter; a figure for nobody. */
export function Avatar({ name = '', picture = '' }: { name?: string | undefined; picture?: string | undefined }) {
  const letter = [...name.trim()][0];
  return (
    <span className="avatar" aria-hidden="true">
      {picture ? <img src={picture} alt="" /> : letter ? letter.toUpperCase() : (
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="9.2" r="3.9" />
          <path d="M4.6 21c.6-4 3.600-6.200 7.400-6.200s6.800 2.200 7.400 6.200" />
        </svg>
      )}
    </span>
  );
}
