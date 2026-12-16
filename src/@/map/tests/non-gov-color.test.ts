import type { Map } from 'mapbox-gl';

import { isDotMuted } from '~/@/country/school-data-type';

import { stylePaintData } from '../map.constant';
import {
  createSchoolLayer,
  createSelectedLayer,
  getCoveragePaint,
  getNonGovDotColor,
  withNonGovDotColors,
} from '../utils';

const dotColor = '#00f';
const nonGovColor = '#1a3c5c';

describe('getNonGovDotColor', () => {
  test('keeps the dot colour without non-gov options', () => {
    expect(
      getNonGovDotColor(dotColor, { nonGovColor, isGlobalView: true }),
    ).toBe(dotColor);
  });

  test('mutes the dot in a non-engaged country view', () => {
    expect(
      getNonGovDotColor(dotColor, {
        nonGovColor,
        isGlobalView: false,
        nonGovDots: { engagedCountryIds: [1], isCountryEngaged: false },
      }),
    ).toBe(nonGovColor);
  });

  test('keeps the dot colour in an engaged country view', () => {
    expect(
      getNonGovDotColor(dotColor, {
        nonGovColor,
        isGlobalView: false,
        nonGovDots: { engagedCountryIds: [1], isCountryEngaged: true },
      }),
    ).toBe(dotColor);
  });

  test('picks the dot colour by country_id in global view, and keeps tiles without it as they are', () => {
    expect(
      getNonGovDotColor(dotColor, {
        nonGovColor,
        isGlobalView: true,
        nonGovDots: { engagedCountryIds: [1, 4], isCountryEngaged: true },
      }),
    ).toEqual([
      'case',
      ['has', 'country_id'],
      ['match', ['get', 'country_id'], [1, 4], dotColor, nonGovColor],
      dotColor,
    ]);
  });

  test('mutes every dot carrying a country_id when no country is engaged', () => {
    expect(
      getNonGovDotColor(dotColor, {
        nonGovColor,
        isGlobalView: true,
        nonGovDots: { engagedCountryIds: [], isCountryEngaged: true },
      }),
    ).toEqual(['case', ['has', 'country_id'], nonGovColor, dotColor]);
  });

  test('keeps the map as it was while the backend does not send school_data_type', () => {
    expect(
      getNonGovDotColor(dotColor, {
        nonGovColor,
        isGlobalView: true,
        nonGovDots: { engagedCountryIds: null, isCountryEngaged: true },
      }),
    ).toBe(dotColor);
  });
});

describe('createSchoolLayer with non-gov dots', () => {
  const mapRoute = {
    map: false,
    country: true,
    schools: false,
    entity: false,
    entityView: false,
  };

  test('repaints a reused layer instead of keeping its old colour', () => {
    const setPaintProperty = vi.fn();
    const map = {
      getLayer: vi.fn(() => ({ source: 'schools' })),
      setLayerZoomRange: vi.fn(),
      setLayoutProperty: vi.fn(),
      setPaintProperty,
    } as unknown as Map;

    createSchoolLayer(map, {
      id: 'status-layer',
      source: 'schools',
      paintData: stylePaintData.dark,
      options: {},
      mapRoute,
      isMobile: false,
      nonGovDots: { engagedCountryIds: [1], isCountryEngaged: false },
    });

    const { dark } = stylePaintData;
    expect(setPaintProperty).toHaveBeenCalledWith(
      'status-layer',
      'circle-color',
      [
        'match',
        ['get', 'connectivity_status'],
        'connected',
        dark.nonGov,
        'not_connected',
        dark.nonGov,
        'unknown',
        dark.nonGov,
        dark.nonGov,
      ],
    );
  });

  test('does not touch reused layers that do not use non-gov dots', () => {
    const setPaintProperty = vi.fn();
    const map = {
      getLayer: vi.fn(() => ({ source: 'schools' })),
      setLayerZoomRange: vi.fn(),
      setLayoutProperty: vi.fn(),
      setPaintProperty,
    } as unknown as Map;

    createSchoolLayer(map, {
      id: 'preview-layer',
      source: 'schools',
      paintData: stylePaintData.dark,
      options: {},
      mapRoute,
      isMobile: false,
    });

    expect(setPaintProperty).not.toHaveBeenCalled();
  });
});

describe('speed and coverage layers with non-gov dots', () => {
  const countryRoute = {
    map: false,
    country: true,
    schools: false,
    entity: false,
    entityView: false,
  };

  test('repaints a reused speed layer with every status muted', () => {
    const setPaintProperty = vi.fn();
    const map = {
      getLayer: vi.fn(() => ({ source: 'schools' })),
      setLayerZoomRange: vi.fn(),
      setLayoutProperty: vi.fn(),
      setPaintProperty,
    } as unknown as Map;
    const { dark } = stylePaintData;

    createSelectedLayer(map, {
      id: 'speed-layer',
      isDynamicLayer: false,
      isLive: true,
      paintData: dark,
      options: {},
      mapRoute: countryRoute,
      isMobile: false,
      nonGovDots: { engagedCountryIds: [1], isCountryEngaged: false },
    });

    const circleColor = JSON.stringify(
      setPaintProperty.mock.calls.find(
        ([, property]) => property === 'circle-color',
      )?.[2],
    );
    ['good', 'moderate', 'bad', 'unknown'].forEach((status) =>
      expect(circleColor).toContain(`"${status}","${dark.nonGov}"`),
    );
    [dark.good, dark.moderate, dark.bad, dark.unknown].forEach((color) =>
      expect(circleColor).not.toContain(`"${color}"`),
    );
  });

  test('coverage mutes every status', () => {
    const { dark } = stylePaintData;
    const circleColor = getCoveragePaint(
      withNonGovDotColors(dark, {
        isGlobalView: false,
        nonGovDots: { engagedCountryIds: [1], isCountryEngaged: false },
      }),
      false,
    )['circle-color'] as unknown[];

    expect(circleColor).not.toContain(dark.good);
    expect(circleColor.slice(-9)).toEqual([
      'good',
      dark.nonGov,
      'moderate',
      dark.nonGov,
      'bad',
      dark.nonGov,
      'unknown',
      dark.nonGov,
      dark.nonGov,
    ]);
  });
});

describe('non-gov paint data', () => {
  test('uses the ticket colours for dark and light themes', () => {
    expect(stylePaintData.dark.nonGov).toBe('#1a3c5c');
    expect(stylePaintData.light.nonGov).toBe('#b0d7fa');
  });
});

describe('isDotMuted', () => {
  const nonGovDots = { engagedCountryIds: [1, 2], isCountryEngaged: true };

  it('follows the selected country in country view', () => {
    expect(isDotMuted(nonGovDots, false, 99)).toBe(false);
    expect(
      isDotMuted({ ...nonGovDots, isCountryEngaged: false }, false, 1),
    ).toBe(true);
  });

  it('follows the clicked dot country in global view', () => {
    expect(isDotMuted(nonGovDots, true, 1)).toBe(false);
    expect(isDotMuted(nonGovDots, true, 3)).toBe(true);
  });

  it('keeps the usual colour when the country is unknown', () => {
    expect(isDotMuted(nonGovDots, true)).toBe(false);
    expect(
      isDotMuted({ engagedCountryIds: null, isCountryEngaged: true }, true, 3),
    ).toBe(false);
  });
});
