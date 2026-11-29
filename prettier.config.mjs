/**
 * Matches the code as it was written before Prettier came in (PLQ-418): single quotes, semicolons,
 * trailing commas, parenthesized arrow parameters and long lines. 200 columns is the width with the
 * smallest reformat of the existing code (narrower widths rewrap tens of thousands of lines).
 */
export default {
  printWidth: 200,
  singleQuote: true,
  semi: true,
  trailingComma: 'all',
  arrowParens: 'always',
};
