import type { Map } from 'mapbox-gl';

import { isUnknownDotMuted } from '~/@/country/school-data-type';

import { stylePaintData } from '../map.constant';
import {
  createSchoolLayer,
  createSelectedLayer,
  getCoveragePaint,
  getUnknownDotColor,
} from '../utils';

const unknownColor = '#00f';
const nonGovColor = '#1a3c5c';

describe('getUnknownDotColor', () => {
  test('keeps the Unknown colour without non-gov options', () => {
    expect(
      getUnknownDotColor(unknownColor, { nonGovColor, isGlobalView: true }),
    ).toBe(unknownColor);
  });

  test('mutes Unknown in a non-engaged country view', () => {
    expect(
      getUnknownDotColor(unknownColor, {
        nonGovColor,
        isGlobalView: false,
        nonGovDots: { engagedCountryIds: [1], isCountryEngaged: false },
      }),
    ).toBe(nonGovColor);
  });

  test('keeps Unknown blue in an engaged country view', () => {
    expect(
      getUnknownDotColor(unknownColor, {
        nonGovColor,
        isGlobalView: false,
        nonGovDots: { engagedCountryIds: [1], isCountryEngaged: true },
      }),
    ).toBe(unknownColor);
  });

  test('picks the Unknown colour by country_id in global view, and keeps tiles without it as they are', () => {
    expect(
      getUnknownDotColor(unknownColor, {
        nonGovColor,
        isGlobalView: true,
        nonGovDots: { engagedCountryIds: [1, 4], isCountryEngaged: true },
      }),
    ).toEqual([
      'case',
      ['has', 'country_id'],
      ['match', ['get', 'country_id'], [1, 4], unknownColor, nonGovColor],
      unknownColor,
    ]);
  });

  test('mutes Unknown on every dot carrying a country_id when no country is engaged', () => {
    expect(
      getUnknownDotColor(unknownColor, {
        nonGovColor,
        isGlobalView: true,
        nonGovDots: { engagedCountryIds: [], isCountryEngaged: true },
      }),
    ).toEqual(['case', ['has', 'country_id'], nonGovColor, unknownColor]);
  });

  test('keeps the map as it was while the backend does not send school_data_type', () => {
    expect(
      getUnknownDotColor(unknownColor, {
        nonGovColor,
        isGlobalView: true,
        nonGovDots: { engagedCountryIds: null, isCountryEngaged: true },
      }),
    ).toBe(unknownColor);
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
        dark.connected,
        'not_connected',
        dark.not_connected,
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

  test('repaints a reused speed layer with only Unknown muted', () => {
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
    expect(circleColor).toContain(`"good","${dark.good}"`);
    expect(circleColor).toContain(`"unknown","${dark.nonGov}"`);
    expect(circleColor).not.toContain(`"unknown","${dark.unknown}"`);
  });

  test('coverage keeps its colours and mutes only Unknown', () => {
    const { dark } = stylePaintData;
    const circleColor = getCoveragePaint(dark, false, dark.nonGov)[
      'circle-color'
    ] as unknown[];

    expect(circleColor).toContain(dark.good);
    expect(circleColor.slice(-3)).toEqual([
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

describe('isUnknownDotMuted', () => {
  const nonGovDots = { engagedCountryIds: [1, 2], isCountryEngaged: true };

  it('follows the selected country in country view', () => {
    expect(isUnknownDotMuted(nonGovDots, false, 99)).toBe(false);
    expect(
      isUnknownDotMuted({ ...nonGovDots, isCountryEngaged: false }, false, 1),
    ).toBe(true);
  });

  it('follows the clicked dot country in global view', () => {
    expect(isUnknownDotMuted(nonGovDots, true, 1)).toBe(false);
    expect(isUnknownDotMuted(nonGovDots, true, 3)).toBe(true);
  });

  it('keeps the usual colour when the country is unknown', () => {
    expect(isUnknownDotMuted(nonGovDots, true)).toBe(false);
    expect(
      isUnknownDotMuted(
        { engagedCountryIds: null, isCountryEngaged: true },
        true,
        3,
      ),
    ).toBe(false);
  });
});
