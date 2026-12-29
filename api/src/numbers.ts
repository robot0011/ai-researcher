// "1,200" is a thousand in English and a little over one in Indonesian, so both readings count.
const readingsOf = (number: string) => [Number(number.replace(',', '.')), ...(/^\d{1,3}([.,]\d{3})+$/.test(number) ? [Number(number.replace(/[.,]/g, ''))] : [])]
const numbersIn = (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(readingsOf)

/** A wrong number is the mistake that a reader is least likely to notice. */
export function usesOnlyNumbersOf(text: string, source: string): boolean {
  const known = new Set(numbersIn(source).flat())
  return numbersIn(text).every((readings) => readings.some((n) => known.has(n)))
}
