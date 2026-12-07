import { LanguageSuffixes } from '~/lib/utils';

import { defaultLanguage, supportedLanguages } from '../constant';
import resources from '.';

const TOKEN = /\{\{[^}]+\}\}|<\/?[^<>]+>/g;
const tokensOf = (text: string) => (text.match(TOKEN) ?? []).sort();

const source = resources[defaultLanguage as keyof typeof resources] as Record<
  string,
  string
>;
const locales = supportedLanguages.filter((lng) => lng !== defaultLanguage);

describe('i18n resources', () => {
  test('every supported language has a bundle', () => {
    expect(Object.keys(resources).sort()).toEqual(
      [...supportedLanguages].sort(),
    );
  });

  // The landing page crashes for a language without compact-number suffixes.
  test.each(supportedLanguages)('%s has compact-number suffixes', (lng) => {
    expect(LanguageSuffixes[lng]).toBeDefined();
  });

  describe.each(locales)('%s', (lng) => {
    const bundle = resources[lng as keyof typeof resources] as Record<
      string,
      string
    >;

    test('has every English key', () => {
      const missing = Object.keys(source).filter((key) => !(key in bundle));
      expect(missing).toEqual([]);
    });

    // Machine translation tends to mangle {{placeholders}} and <Trans> tags.
    test('keeps the same placeholders and tags as English', () => {
      const broken = Object.keys(source).filter(
        (key) =>
          key in bundle &&
          tokensOf(bundle[key]).join() !== tokensOf(source[key]).join(),
      );
      expect(broken).toEqual([]);
    });
  });
});
