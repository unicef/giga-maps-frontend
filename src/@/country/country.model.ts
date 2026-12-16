import { combine, createEvent, createStore, guard, merge, restore, sample } from 'effector';

import { fetchCountriesFx, fetchCountryFx } from '~/api/project-connect';
import {
  Country,
  CountryBasic
} from '~/api/types';
import { $isMobile } from '~/core/media-query';
import { $mapRoutes, mapCountry, mapEntity, mapOverview, mapSchools } from '~/core/routes';
import { setPayload } from '~/lib/effector-kit';
import { extractDataWithMapping, reconstructJson } from '~/lib/utils/json-mapper.util';

import { PointCoordinates } from "../../core/global-types";
import { $activeEntityTypes } from '../entities/models/entity.model';
import { EntityType } from '../entities/types/base-entity.type';
import { defaultWorldView } from '../map/map.constant';
import { $isAdminBoundaries, $isTilesAndLables, $map, $style, $stylePaintData, onReloadedMap } from '../map/map.model';
import {
  parseAdvancedFilters,
  selectAdvancedFiltersForEntities,
} from '../map/ui/advanced-filter/advanced-filter.model';
import { countryTranslationFx } from '../sidebar/effects/all-translation-fx';
import { countryMapping } from './country.constant';
import { getCountryAdminCode } from './country.utils';
import { addCountriesFx, zoomToCountryFx } from './effects';
import { createUpdateCountriesLayer } from './effects/create-update-countries-layer';
import { getUserCurrentCountryISOFx } from './effects/detect-country-iso';
import { updateLookupSourceForAdmin0, updateLookupSourceForAdmin1 } from './effects/update-lookup-source-map';
import { getEngagedCountryIds, hasNonEngagedCountries, isEngagedCountry } from './school-data-type';

export const onLoadPage = createEvent();
export const changeCountryCode = createEvent<string>();
export const $countryCode = createStore<string>('');
$countryCode.on(changeCountryCode, setPayload);
export const $admin1Code = mapCountry.params.map((params) => (params?.path && getCountryAdminCode(params?.path)?.admin1) || null);

export const $countryAdminSchoolId = createStore<number | null>(null);

export const $countries = createStore<CountryBasic[] | null>(null);
$countries.on(fetchCountriesFx.doneData, setPayload);

export const $countryIdToCode = $countries.map((countries) => countries?.reduce((acc, country) => {
  acc[country.id] = country.code.toLowerCase()
  return acc;
}, {} as Record<string, string>) ?? {});

export const $country = createStore<Country | null>(null);
export const $countryId = $country.map(country => country?.id ?? null);
$country.on(fetchCountryFx.doneData, setPayload);

export const $engagedCountryIds = $countries.map(getEngagedCountryIds);
export const $isCountryEngaged = $country.map(isEngagedCountry);
export const $nonGovDotOptions = combine({
  engagedCountryIds: $engagedCountryIds,
  isCountryEngaged: $isCountryEngaged,
});

// 'extra': global view adds a Non-government source row to the statuses; 'muted': a
// non-engaged country shows only that row, and its speed/coverage marks in the non-gov colour.
export type NonGovLegendMode = 'none' | 'extra' | 'muted';
export const $nonGovLegendMode = combine(
  $mapRoutes,
  $countries,
  $isCountryEngaged,
  (routes, countries, isCountryEngaged): NonGovLegendMode => {
    if (routes.map) return hasNonEngagedCountries(countries) ? 'extra' : 'none';
    return isCountryEngaged ? 'none' : 'muted';
  },
);
$country.on(countryTranslationFx.doneData, (state, payload) => {
  const { data } = payload as { data: Record<string, string> }
  const result = reconstructJson(data, state as Country) as Country;
  return { ...result }
})

export const $countryMapping = createStore<[string, string][]>([]);
$countryMapping.on(fetchCountryFx.doneData, (_, payload) => {
  return Object.entries(extractDataWithMapping(payload, countryMapping)).filter(([_key, value]) => !!value);
})

type CountryTextField = {
  [Field in keyof Country]-?: Country[Field] extends string ? Field : never;
}[keyof Country];

const mapCountryFieldByEntity = (fields: Record<EntityType, CountryTextField>) =>
  $country.map(
    (country) =>
      Object.fromEntries(
        Object.entries(fields).map(([entityType, field]) => [
          entityType,
          country?.[field] ?? '',
        ]),
      ) as Record<EntityType, string>,
  );

export const $dataSourceByEntity = mapCountryFieldByEntity({
  [EntityType.SCHOOL]: 'data_source',
  [EntityType.HEALTH]: 'health_data_source',
});
export const $dataSourceDescriptionByEntity = mapCountryFieldByEntity({
  [EntityType.SCHOOL]: 'data_source_description',
  [EntityType.HEALTH]: 'health_data_source_description',
});
export const $countryActiveFiltersList = $country.map((country) => country?.active_filters_list ?? null);
export const $isLoadinCountry = fetchCountryFx.pending;
export const $countryBenchmark = $country.map((country) => country?.benchmark_metadata?.live_layer ?? {});
export const $countryConnectivityNames = $country.map((country) => country?.benchmark_metadata?.benchmark_name ?? {});
export const $countryDefaultNational = $country.map((country) => country?.benchmark_metadata?.default_national_benchmark ?? {});
export const $countryActiveLayersDataById = $country.map((country) => country?.active_layers_list?.reduce((acc, layer) => ({ ...acc, [layer.data_layer_id]: layer }), {} as Record<string, any>) ?? {});

export const $admin1Data = sample({
  source: combine($country, $admin1Code, (country, admin1Code) => {
    if (country && admin1Code) {
      return country.admin1_metadata.find((admin) => admin.giga_id_admin === admin1Code) ?? null;
    }
    return null;
  })
});
export const $admin1Id = $admin1Data.map((data) => data?.id ?? null);
export const $admin1Name = $admin1Data.map((data) => (data?.name ?? data?.name_en) ?? null);

export const setSchoolFocusLatLng = createEvent<PointCoordinates>();
export const $schoolFocusLatLng = restore<PointCoordinates>(setSchoolFocusLatLng, null);
export const onRecenterView = createEvent();
// Back to the global view without moving the camera.
export const clearMapSelection = createEvent();
export const $keepMapView = restore(clearMapSelection.map(() => true), false);
export const $worldview = createStore<string>(defaultWorldView);
$worldview.on(getUserCurrentCountryISOFx.doneData, setPayload);

export const setZoomCountryCode = createEvent<string>();
export const $zoomedCountryCode = restore(setZoomCountryCode, '');
$zoomedCountryCode.on(zoomToCountryFx.doneData, setPayload);

const $allCountrySearchParams = mapCountry.router.search.map(search => {
  const searchParams = new URLSearchParams(search);
  return {
    searchParamsURL: searchParams,
    filtersByEntity: parseAdvancedFilters(searchParams),
  };
});

export const $advancedFiltersByEntity = $allCountrySearchParams.map(
  ({ filtersByEntity }) => filtersByEntity,
);

export const $countrySearchParams = combine(
  $allCountrySearchParams,
  $activeEntityTypes,
  (params, activeEntityTypes) => {
    const activeFilters = selectAdvancedFiltersForEntities(
      params.filtersByEntity,
      activeEntityTypes,
    );

    return {
      ...params,
      ...activeFilters,
    };
  },
);

export const $countrySearchString = $countrySearchParams.map(
  ({ searchParams }) => searchParams,
);

const $mapContext = combine({
  map: $map,
  paintData: $stylePaintData,
  country: $country,
  countryCode: $countryCode,
  zoomedCountryCode: $zoomedCountryCode,
  isMobile: $isMobile,
});

// detail and country view
sample({
  clock: merge([
    $map,
    mapSchools.router.historyUpdate,
    mapEntity.visible,
    mapEntity.router.historyUpdate,
    mapEntity.router.search,
    mapCountry.params,
  ]),
  source: combine({
    schoolParams: mapSchools.router.search,
    entityParams: mapEntity.router.search,
    countryParams: mapCountry.params,
    isSchoolView: mapSchools.visible,
    isEntityView: mapEntity.visible,
    isCountryView: mapCountry.visible,
  }),
  fn: ({
    countryParams,
    entityParams,
    isCountryView,
    isEntityView,
    isSchoolView,
    schoolParams,
  }) => {
    let countryCode = '';
    if (isCountryView) {
      countryCode = countryParams?.code ?? '';
    } else if (isEntityView) {
      const params = new URLSearchParams(entityParams);
      countryCode = params.get('country')?.toLowerCase() ?? '';
    } else if (isSchoolView) {
      const params = new URLSearchParams(schoolParams);
      countryCode = params.get('country')?.toLowerCase() ?? '';
    }
    return countryCode;
  },
  target: changeCountryCode,
});

// Routing


// Fetch country data and schools data
sample({
  source: $countryCode,
  filter: (countryCode) => Boolean(countryCode),
  target: fetchCountryFx,
});

// Check received country for relevance
export const countryReceived = guard({
  source: sample({
    source: $countryCode,
    clock: fetchCountryFx.done,
    fn: (countryCode, { params }) => ({
      countryCode,
      doneCountryCode: params,
    }),
  }),
  filter: ({ countryCode, doneCountryCode }) => countryCode === doneCountryCode,
})

sample({
  source: combine($mapContext),
  clock: merge([$map, onReloadedMap]),
  fn: ([{ map, paintData, countryCode }]) => ({
    map,
    paintData,
    countryCode,
  }),
  filter: (_, clock) => {
    return Boolean(clock);
  },
  target: addCountriesFx,
});

sample({
  clock: merge([
    addCountriesFx.doneData,
    mapCountry.router.historyUpdate,
    updateLookupSourceForAdmin1.doneData,
    $isTilesAndLables, $isAdminBoundaries
  ]),
  source: combine({
    mapContext: $mapContext,
    params: mapCountry.params,
    isMobile: $isMobile,
    isAdminBoundaries: $isAdminBoundaries,
    isTilesAndLables: $isTilesAndLables,
    worldView: $worldview,
    style: $style
  }),
  fn: ({ mapContext, params, ...others }) => {
    const { admin1: admin1Code } = getCountryAdminCode(params?.path);
    const levelsCode = [mapContext.countryCode, admin1Code].filter(Boolean)
    const levelLength = levelsCode.length;
    return {
      ...mapContext,
      selectedLevel: levelLength,
      levelsCode,
      ...others
    }
  },
  target: createUpdateCountriesLayer
});

const $isEntityRoute = combine(mapEntity.visible, mapSchools.visible, (entity, schools) => entity || schools);

// Zoom to country bounds
sample({
  clock: merge([countryReceived, createUpdateCountriesLayer.doneData, $schoolFocusLatLng, onRecenterView, $countryAdminSchoolId]),
  source: combine({ mapContext: $mapContext, params: mapCountry.params, schoolFocusLatLng: $schoolFocusLatLng, countryAdminSchoolId: $countryAdminSchoolId, keepCurrentView: $keepMapView, isEntityRoute: $isEntityRoute }),
  // The focus is empty until the entity loads; refitting then zooms out and back.
  filter: ({ isEntityRoute, schoolFocusLatLng, countryAdminSchoolId }) =>
    !isEntityRoute || Boolean(schoolFocusLatLng) || Boolean(countryAdminSchoolId),
  fn: ({ mapContext, params, schoolFocusLatLng, countryAdminSchoolId, keepCurrentView }) => {
    const { admin1: admin1Code } = getCountryAdminCode(params?.path);
    const levelsCode = [mapContext.countryCode, (admin1Code ?? countryAdminSchoolId)].filter(Boolean)
    const levelLength = levelsCode.length;
    return {
      ...mapContext,
      levelsCode,
      selectedLevel: levelLength,
      schoolFocusLatLng,
      keepCurrentView
    }
  },
  target: zoomToCountryFx,
});

$keepMapView.reset(zoomToCountryFx.doneData.filter({ fn: (result) => result === 'map' }));

sample({
  clock: merge([$countryId, $map]),
  source: combine({ map: $map, country: $country }),
  fn: ({ map, country }) => ({
    map,
    admin1List: country?.admin1_metadata
  }),
  filter: ({ map, country }) => Boolean(map && country),
  target: updateLookupSourceForAdmin1
})

sample({
  clock: merge([$map, $countries]),
  source: combine({ map: $map, countries: $countries }),
  fn: ({ map, countries }) => ({
    map,
    countries
  }),
  filter: ({ map, countries }) => Boolean(map && countries),
  target: updateLookupSourceForAdmin0
})

// call and get country iso on page load
sample({
  clock: onLoadPage,
  target: getUserCurrentCountryISOFx
})

onLoadPage();
$countryCode.reset(mapOverview.visible);
$country.reset($countryCode, fetchCountryFx.fail, mapOverview.visible);
$schoolFocusLatLng.reset(mapSchools.router.historyUpdated, mapEntity.router.historyUpdated)
$zoomedCountryCode.reset(onRecenterView);
