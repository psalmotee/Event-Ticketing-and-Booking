let nowProvider = () => Date.now();

export function createClock(initialNow) {
  let currentNow = typeof initialNow === "function" ? initialNow : () =>
    initialNow instanceof Date ? initialNow.getTime()
      : initialNow === undefined ? Date.now() : new Date(initialNow).getTime();

  return {
    now() {
      const value = currentNow();
      return value instanceof Date ? value : new Date(value);
    },
    setNow(value) {
      currentNow = typeof value === "function" ? value : () =>
        value instanceof Date ? value.getTime() : new Date(value).getTime();
    },
  };
}

export const clock = createClock();

export function setClock(value) {
  if (value?.setNow) clock.setNow(value.now);
  else clock.setNow(value);
}

export function getNow() {
  return clock.now();
}

export default clock;

