import { format } from 'date-fns';
import {
  CircleLayer,
  CircleLayout,
  CirclePaint,
  Expression,
  Map,
  MapboxGeoJSONFeature,
  MapLayerMouseEvent,
  VectorSource,
} from 'mapbox-gl';

import { EntityType } from '~/@/entities';
import type {
  EntityConfig,
  EntityMapAnimationConfig,
  EntityMapZoomRadius,
  MarkerType,
} from '~/@/entities/config/entity-config.types';
import { getEntityTypeCodeParam } from '~/@/entities/utils/entity-query-params';
import { getBaseUrl } from '~/api/project-connect';
import {
  GeoJSONFeatureCollection,
  GeoJSONPoint,
  PointCoordinates,
} from '~/core/global-types';
import { gigaThemeList, ThemeType } from '~/core/theme.model';
import { IntervalUnit } from '~/lib/date-fns-kit/types';

import { $countryCode, setSchoolFocusLatLng } from '../country/country.model';
import {
  ConnectivityBenchMarks,
  ConnectivityDistribution,
  ConnectivityStatusDistribution,
  Layers,
} from '../sidebar/sidebar.constant';
import { registerDevMultipleSchoolSameLocationHighlight } from './dev/multiple-school-same-location-highlight';
import { $isMapLoading } from './loading.model';
import {
  animateCircleConfig,
  Colors,
  CONNECTIVITY_STATUS_SOURCE,
  CONNECTIVITY_STATUS_URL,
  CONNECTIVITY_URL,
  CountryPaintData,
  DEFAULT_SOURCE,
  defaultWorldView,
  LayerDataProps,
  mapPaintData,
  getEntityLogicalLayerId,
  SCHOOL_LAYER_ID,
  CIRCLE_MAX_ZOOM_CONFIG,
  maxZoom,
} from './map.constant';
import {
  $activeSchoolPopup,
  closeEntityPopup,
  resetDublicateSchoolClickData,
  setPopupOnClickDot,
} from './map.model';
import { ChangeLayerOptions, StylePaintData } from './map.types';

type MapAnimationConfigSource = Pick<
  EntityConfig,
  'markerType' | 'mapAnimation'
>;

const defaultMapZoomRadius: EntityMapZoomRadius[] = [
  { zoom: 0, radius: 0.3 },
  { zoom: 2, radius: 1 },
  { zoom: 4, radius: 1.5 },
  { zoom: 5, radius: 2 },
  { zoom: 8, radius: 4 },
  { zoom: 10, radius: 6 },
  { zoom: 12, radius: 8 },
  { zoom: 14, radius: 10 },
];

const defaultCircleMapAnimation: EntityMapAnimationConfig = {
  zoomRadius: defaultMapZoomRadius,
  growSpeed: 1,
  glowMinScale: 1,
  glowMaxScale: 3,
};

const defaultSymbolMapAnimation: EntityMapAnimationConfig = {
  zoomRadius: defaultMapZoomRadius,
  growSpeed: 1,
  glowMinScale: 1,
  glowMaxScale: 3,
};

const symbolTextSizeScale = 2.5;
const transparentSymbolColor = 'rgba(0, 0, 0, 0)';

const getDefaultMapAnimation = (
  markerType: MarkerType,
): EntityMapAnimationConfig =>
  markerType === 'symbol'
    ? defaultSymbolMapAnimation
    : defaultCircleMapAnimation;

const getEntityMapAnimation = (
  entityConfig?: MapAnimationConfigSource,
  fallbackMarkerType: MarkerType = 'circle',
): EntityMapAnimationConfig => {
  const markerType = entityConfig?.markerType ?? fallbackMarkerType;
  const defaultConfig = getDefaultMapAnimation(markerType);
  const config = entityConfig?.mapAnimation;

  return {
    ...defaultConfig,
    ...config,
    zoomRadius: config?.zoomRadius?.length
      ? config.zoomRadius
      : defaultConfig.zoomRadius,
    growSpeed:
      config?.growSpeed && config.growSpeed > 0
        ? config.growSpeed
        : defaultConfig.growSpeed,
  };
};

const getOrderedZoomRadius = (
  zoomRadius: EntityMapZoomRadius[],
): EntityMapZoomRadius[] =>
  zoomRadius.reduce<EntityMapZoomRadius[]>((ordered, stop) => {
    const insertIndex = ordered.findIndex(({ zoom }) => stop.zoom < zoom);
    if (insertIndex === -1) return [...ordered, stop];
    return [
      ...ordered.slice(0, insertIndex),
      stop,
      ...ordered.slice(insertIndex),
    ];
  }, []);

const getRadiusAtZoom = (
  zoomRadius: EntityMapZoomRadius[],
  zoom: number,
): number => {
  const stops = getOrderedZoomRadius(zoomRadius).map(
    ({ zoom: stopZoom, radius }) => [stopZoom, radius] as [number, number],
  );

  return getInterpolatedValue(stops, zoom) ?? stops[0]?.[1] ?? 0;
};

const getRadiusExpression = (
  zoomRadius: EntityMapZoomRadius[],
  scale = 1,
): unknown[] => {
  const expression: unknown[] = ['interpolate', ['linear'], ['zoom']];
  getOrderedZoomRadius(zoomRadius).forEach(({ zoom, radius }) => {
    expression.push(zoom, radius * scale);
  });
  return expression;
};

const getEntityRadiusExpression = (
  entityConfig?: MapAnimationConfigSource,
  fallbackMarkerType: MarkerType = 'circle',
  scale = 1,
): unknown[] =>
  getRadiusExpression(
    getEntityMapAnimation(entityConfig, fallbackMarkerType).zoomRadius,
    scale,
  );

const getEntityTextSizeExpression = (
  entityConfig?: MapAnimationConfigSource,
  scale = 1,
): unknown[] =>
  getEntityRadiusExpression(
    entityConfig,
    'symbol',
    scale * symbolTextSizeScale,
  );

const withEntityCircleRadius = (
  paint: CirclePaint | undefined,
  entityConfig?: MapAnimationConfigSource,
): CirclePaint | undefined => {
  if (!paint) return paint;
  return {
    ...paint,
    'circle-radius': getEntityRadiusExpression(entityConfig, 'circle'),
  } as unknown as CirclePaint;
};

interface CreateSourceType {
  source?: string;
  minzoom?: number;
  url: string;
  map: Map;
  schoolData?: GeoJSONFeatureCollection;
}

export const isDefaultStyle = (style: string) => {
  return gigaThemeList.includes(style as ThemeType);
};

export const entityDotLayerIds: Record<string, Set<string>> = {
  [CONNECTIVITY_STATUS_SOURCE]: new Set(),
  [DEFAULT_SOURCE]: new Set(),
};

export const unregisterEntityDotLayer = (id: string, source?: string) => {
  const sources = source ? [source] : Object.keys(entityDotLayerIds);
  sources.forEach((item) => entityDotLayerIds[item]?.delete(id));
};

// Half side of the hit box: 12x12 px for a mouse, 44x44 px for a finger (TECH-11730).
export const DOT_HIT_MOUSE = 6;
export const DOT_HIT_TOUCH = 22;

export const getDotHitRadius = (event?: Event) =>
  (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) ||
  (event as PointerEvent | undefined)?.pointerType === 'touch' ||
  (event as PointerEvent | undefined)?.pointerType === 'pen' ||
  window.matchMedia('(pointer: coarse)').matches
    ? DOT_HIT_TOUCH
    : DOT_HIT_MOUSE;

export const isConnectivity = (id: string) =>
  id === `${Layers.connectivity}_layer`;
export const isCoverage = (id: string) => id === `${Layers.coverage}_layer`;

const getEntityTypeFromMapLayerId = (layerId?: string): EntityType | null => {
  if (!layerId) return null;
  const logicalLayerId = getEntityLogicalLayerId(layerId);
  if (logicalLayerId.startsWith('entity-status-')) {
    return logicalLayerId.replace('entity-status-', '') as EntityType;
  }

  const selectedLayerMatch = logicalLayerId.match(
    /^entity-selected-(.+)-[^-]+$/,
  );
  if (selectedLayerMatch?.[1]) {
    return selectedLayerMatch[1] as EntityType;
  }

  return null;
};

const getEntityIdFromFeatureProperties = (
  properties: MapboxGeoJSONFeature['properties'],
  entityType: EntityType | null,
): number | null => {
  if (!properties) return null;

  const entityId =
    (entityType ? properties[`${entityType}_entity_id`] : undefined) ??
    (entityType ? properties[`${entityType}_id`] : undefined) ??
    properties.entity_id ??
    properties.id ??
    (entityType === EntityType.SCHOOL ? properties.school_id : undefined);

  const numericEntityId = Number(entityId);
  return Number.isFinite(numericEntityId) && numericEntityId > 0
    ? numericEntityId
    : null;
};

export const removePreviewsMapClickHandlers = (_map: Map, source: string) => {
  if (!entityDotLayerIds[source]?.size) return;
  entityDotLayerIds[source].clear();
  resetDublicateSchoolClickData();
};

type EntityDotHit = {
  feature: MapboxGeoJSONFeature;
  entityType: EntityType;
  entityId: number;
};

export const getEntityDotAt = (
  map: Map,
  point: { x: number; y: number },
  hitRadius = DOT_HIT_MOUSE,
): EntityDotHit | undefined => {
  const layers = Object.values(entityDotLayerIds)
    .flatMap((ids) => [...ids])
    .filter((id) => map.getLayer(id));
  if (!layers.length) return undefined;

  const features = map.queryRenderedFeatures(
    [
      [point.x - hitRadius, point.y - hitRadius],
      [point.x + hitRadius, point.y + hitRadius],
    ],
    { layers },
  );
  const distanceTo = (feature: MapboxGeoJSONFeature) => {
    const coordinates = (feature.geometry as GeoJSONPoint)?.coordinates;
    if (!coordinates) return Infinity;
    const projected = map.project(coordinates as PointCoordinates);
    return Math.hypot(projected.x - point.x, projected.y - point.y);
  };
  // The sort is stable, so on ties the topmost rendered layer still wins.
  const sorted = features
    .map((feature) => ({ feature, distance: distanceTo(feature) }))
    .toSorted((a, b) => a.distance - b.distance);

  for (const { feature } of sorted) {
    const entityType = getEntityTypeFromMapLayerId(feature.layer?.id);
    const entityId =
      entityType &&
      getEntityIdFromFeatureProperties(feature.properties, entityType);
    if (entityType && entityId) return { feature, entityType, entityId };
  }
  return undefined;
};

const mapsWithEntityDotEvents = new WeakSet<Map>();

const addEntityDotEvents = (map: Map) => {
  if (mapsWithEntityDotEvents.has(map)) return;
  mapsWithEntityDotEvents.add(map);

  map.on('click', (e: MapLayerMouseEvent) => {
    const hit = getEntityDotAt(map, e.point, getDotHitRadius(e.originalEvent));
    if (!hit) return;
    const { feature, entityType, entityId } = hit;
    const activePopup = $activeSchoolPopup.getState();
    if (activePopup?.id === entityId && activePopup.entityType === entityType) {
      closeEntityPopup();
      return;
    }
    setSchoolFocusLatLng(
      (feature.geometry as GeoJSONPoint).coordinates as PointCoordinates,
    );
    setPopupOnClickDot({
      id: entityId,
      entityType,
      geopoint: feature.geometry as GeoJSONPoint,
      allowDublicateSchoolIds: true,
      countryId: Number(feature.properties?.country_id) || undefined,
    });
  });

  let isHoveringDot = false;
  map.on('mousemove', (e: MapLayerMouseEvent) => {
    const hasDot = !!getEntityDotAt(map, e.point, DOT_HIT_MOUSE);
    if (hasDot) {
      map.getCanvas().style.cursor = 'pointer';
    } else if (isHoveringDot) {
      map.getCanvas().style.cursor = '';
    }
    isHoveringDot = hasDot;
  });
};

export const onClickOnEntityDots = (map: Map, id: string, source: string) => {
  if (!entityDotLayerIds[source]) {
    entityDotLayerIds[source] = new Set();
  }
  entityDotLayerIds[source].add(id);
  addEntityDotEvents(map);
};

export const onClickOnSchoolDots = onClickOnEntityDots;

const setCurrentRadius = (
  entityConfig?: MapAnimationConfigSource,
  fallbackMarkerType: MarkerType = 'circle',
) => {
  let lastZoom = Number.NaN;
  let radiusValue = {
    baseRadius: 0,
    startRadius: 0,
    maxRadius: 0,
  };
  const { glowMaxScale, glowMinScale, zoomRadius } = getEntityMapAnimation(
    entityConfig,
    fallbackMarkerType,
  );
  return (currentZoom: number) => {
    if (currentZoom === lastZoom) {
      return radiusValue;
    }
    lastZoom = currentZoom;
    const baseRadius = getRadiusAtZoom(zoomRadius, currentZoom);
    radiusValue = {
      baseRadius,
      startRadius: baseRadius * glowMinScale,
      maxRadius: baseRadius * glowMaxScale,
    };
    return radiusValue;
  };
};

const getSymbolPulseScaleRange = (
  entityConfig?: MapAnimationConfigSource,
  fallbackMarkerType: MarkerType = 'symbol',
): { minScale: number; haloWidthScale: number } => {
  const { glowMinScale, glowMaxScale } = getEntityMapAnimation(
    entityConfig,
    fallbackMarkerType,
  );
  const minScale = Math.max(glowMinScale, 0);
  const maxScale = Math.max(glowMaxScale, minScale);

  return {
    minScale,
    haloWidthScale: (maxScale - minScale) / 2,
  };
};

type MarkerAnimationLayer = {
  id: string;
  entityConfig?: MapAnimationConfigSource;
  fallbackMarkerType: MarkerType;
  minZoom?: number;
  maxZoom?: number;
};

export function animateCircles({
  map,
  id: layer,
  entityConfig,
  fallbackMarkerType = 'circle',
  maxZoom,
  zoomVariant,
}: {
  map: Map;
  id: string;
  entityConfig?: MapAnimationConfigSource;
  fallbackMarkerType?: MarkerType;
  maxZoom?: number;
  zoomVariant?: {
    id: string;
    entityConfig?: MapAnimationConfigSource;
    fallbackMarkerType?: MarkerType;
    minZoom?: number;
    maxZoom?: number;
  };
}) {
  const animationFrameData = { requestId: 0 };
  const {
    opacityMax,
    opacityMin,
    symbolHaloActivationWidth,
    symbolHaloMaxBlur,
  } = animateCircleConfig;
  const animationLayerConfigs: MarkerAnimationLayer[] = [
    {
      id: layer,
      entityConfig,
      fallbackMarkerType,
      maxZoom,
    },
    ...(zoomVariant
      ? [
        {
          fallbackMarkerType: 'circle' as MarkerType,
          ...zoomVariant,
        },
      ]
      : []),
  ];
  const animationLayers = animationLayerConfigs.map((animationLayer) => {
    const { growSpeed } = getEntityMapAnimation(
      animationLayer.entityConfig,
      animationLayer.fallbackMarkerType,
    );
    return {
      ...animationLayer,
      duration: animateCircleConfig.duration / growSpeed,
      symbolPulseScaleRange: getSymbolPulseScaleRange(
        animationLayer.entityConfig,
        animationLayer.fallbackMarkerType,
      ),
      getMaxRadius: setCurrentRadius(
        animationLayer.entityConfig,
        animationLayer.fallbackMarkerType,
      ),
    };
  });
  let startTime = performance.now();
  function animateFrame(time: number) {
    if ($isMapLoading.getState()) {
      startTime = time;
      animationFrameData.requestId = requestAnimationFrame(animateFrame);
      return;
    }
    const zoom = Number(map.getZoom().toFixed(1));
    const activeLayer = animationLayers.find(
      ({ minZoom, maxZoom: layerMaxZoom }) =>
        (minZoom == null || zoom >= minZoom) &&
        (layerMaxZoom == null || zoom < layerMaxZoom),
    );
    if (!activeLayer) {
      startTime = time;
      animationFrameData.requestId = requestAnimationFrame(animateFrame);
      return;
    }
    const mapLayer = map.getLayer(activeLayer.id) as
      | { type?: string }
      | undefined;
    if (!mapLayer) {
      startTime = time;
      animationFrameData.requestId = requestAnimationFrame(animateFrame);
      return;
    }
    const { baseRadius, startRadius, maxRadius } =
      activeLayer.getMaxRadius(zoom);
    const cycleProgress =
      ((time - startTime) / activeLayer.duration) % 2;
    const directionalProgress =
      cycleProgress <= 1 ? cycleProgress : 2 - cycleProgress;
    const easedProgress =
      (1 - Math.cos(Math.PI * directionalProgress)) / 2;
    const radius =
      startRadius + easedProgress * (maxRadius - startRadius);
    const opacity =
      opacityMax - easedProgress * (opacityMax - opacityMin);
    if (mapLayer.type === 'symbol') {
      const radiusRange = maxRadius - startRadius;
      const glowProgress =
        radiusRange > 0
          ? Math.min(Math.max((radius - startRadius) / radiusRange, 0), 1)
          : 0;
      const symbolHaloMaxWidth =
        baseRadius *
        symbolTextSizeScale *
        activeLayer.symbolPulseScaleRange.haloWidthScale;
      const symbolHaloWidth =
        symbolHaloActivationWidth +
        glowProgress * (symbolHaloMaxWidth - symbolHaloActivationWidth);
      map.setPaintProperty(activeLayer.id, 'text-opacity', opacity);
      map.setPaintProperty(
        activeLayer.id,
        'text-halo-width',
        symbolHaloWidth,
      );
      map.setPaintProperty(
        activeLayer.id,
        'text-halo-blur',
        glowProgress * symbolHaloMaxBlur,
      );
    } else {
      map.setPaintProperty(activeLayer.id, 'circle-radius', radius);
      map.setPaintProperty(activeLayer.id, 'circle-opacity', opacity);
    }
    animationFrameData.requestId = requestAnimationFrame(animateFrame);
  }
  animationFrameData.requestId = requestAnimationFrame(animateFrame);
  return animationFrameData;
}
export const getDynamicUrl = () => 'api/v2/entities/layers/map';

const getVisibleEntityTypes = (
  entityRegistry: ChangeLayerOptions['entityRegistry'],
): EntityType[] =>
  Object.entries(entityRegistry ?? {})
    .filter(([, config]) => config.visible)
    .map(([entityType]) => entityType as EntityType);

const getMapRequestEntityTypes = (
  activeEntityTypes: EntityType[] | undefined,
  entityRegistry: ChangeLayerOptions['entityRegistry'],
): {
  entityTypes: EntityType[];
  allEntityTypes: EntityType[];
} => {
  const visibleEntityTypes = getVisibleEntityTypes(entityRegistry);
  const allEntityTypes = visibleEntityTypes.length
    ? visibleEntityTypes
    : (activeEntityTypes ?? []);
  const entityTypes = activeEntityTypes ?? [];

  return { entityTypes, allEntityTypes };
};

const getEntityLayerId = ({
  entityType,
  selectedLayerIdByEntity,
}: {
  entityType: EntityType;
  selectedLayerIdByEntity?: Partial<Record<EntityType, number | null>>;
}) => selectedLayerIdByEntity?.[entityType] ?? null;

const getEntityTypesWithLayerId = ({
  entityTypes,
  layerUtils,
}: {
  entityTypes: EntityType[];
  layerUtils: ChangeLayerOptions['layerUtils'];
}) => {
  return entityTypes.filter((entityType) =>
    Boolean(
      getEntityLayerId({
        entityType,
        selectedLayerIdByEntity: layerUtils.selectedLayerIdByEntity,
      }),
    ),
  );
};

const generateEntityMapParams = ({
  entityTypes,
  layerUtils,
  intervalByEntity,
  intervalUnitByEntity,
  connectivityBenchMarkByEntity,
  isGlobalView,
}: Pick<
  ChangeLayerOptions,
  | 'connectivityBenchMarkByEntity'
  | 'intervalByEntity'
  | 'intervalUnitByEntity'
  | 'layerUtils'
> & {
  entityTypes: EntityType[];
  isGlobalView: boolean;
}) => {
  const params = new URLSearchParams();
  if (isGlobalView) params.set('limit', '12000');

  entityTypes.forEach((entityType) => {
    const prefix = entityType + '_';
    const entityLayerId = isGlobalView
      ? (layerUtils.globalLayerDataByEntity?.[entityType]?.id ?? null)
      : getEntityLayerId({
        entityType,
        selectedLayerIdByEntity: layerUtils.selectedLayerIdByEntity,
      });
    const isLive = Boolean(
      layerUtils.currentLayerTypeUtilsByEntity?.[entityType]?.isLive,
    );

    if (isLive) {
      const entityInterval = intervalByEntity?.[entityType];
      const entityIntervalUnit =
        intervalUnitByEntity?.[entityType] ?? IntervalUnit.week;
      if (entityInterval) {
        params.set(
          prefix + 'start_date',
          format(entityInterval.start, 'dd-MM-yyyy'),
        );
        params.set(
          prefix + 'end_date',
          format(entityInterval.end, 'dd-MM-yyyy'),
        );
        params.set(
          prefix + 'is_weekly',
          String(entityIntervalUnit === IntervalUnit.week),
        );
      }
    }

    if (entityLayerId) {
      params.set(prefix + 'layer_id', String(entityLayerId));
    }

    params.set(
      prefix + 'benchmark',
      connectivityBenchMarkByEntity?.[entityType] ??
      ConnectivityBenchMarks.global,
    );
    params.set(prefix + 'include_same_location', 'false');
  });

  return params.toString();
};

export const getCountryParams = (
  country: boolean,
  countryId?: number,
  admin1Id?: number | null,
) => {
  let params = country && countryId ? `country_id=${countryId}` : '';
  if (admin1Id) {
    params += `&admin1_id=${admin1Id}`;
  }
  return params;
};

export const getEntityDetailExclusionParam = ({
  entityPageSelection,
  mapRoute,
}: Pick<ChangeLayerOptions, 'entityPageSelection' | 'mapRoute'>) => {
  const { entityType, ids = [] } = entityPageSelection ?? {};
  const isEntityDetailView = mapRoute.entity || mapRoute.schools;
  if (!isEntityDetailView || !entityType || ids.length !== 1) return '';

  return `${entityType}_exclude_same_coords_except_id=${ids[0]}`;
};

export const generateStaticLayerUrl = ({
  activeEntityTypes,
  mapRoute,
  country,
  admin1Id,
  countrySearch,
  entityPageSelection,
  entityRegistry,
}: Pick<
  ChangeLayerOptions,
  | 'activeEntityTypes'
  | 'entityRegistry'
  | 'mapRoute'
  | 'country'
  | 'countrySearch'
  | 'entityPageSelection'
> & { admin1Id?: number | null }) => {
  const countryParams = getCountryParams(!mapRoute.map, country?.id, admin1Id);
  const { allEntityTypes } = getMapRequestEntityTypes(
    activeEntityTypes,
    entityRegistry,
  );
  const entityParams =
    'entity_type__code=' +
    getEntityTypeCodeParam(activeEntityTypes, allEntityTypes);
  const query = [countryParams, entityParams].filter(Boolean).join('&');
  let params = getBaseUrl(CONNECTIVITY_STATUS_URL + '/?' + query);
  if (countrySearch) {
    params += '&' + countrySearch;
  }
  const entityDetailExclusionParam = getEntityDetailExclusionParam({
    entityPageSelection,
    mapRoute,
  });
  if (entityDetailExclusionParam) {
    params += '&' + entityDetailExclusionParam;
  }
  return params + '&z={z}&x={x}&y={y}.mvt';
};
export const generateLayerUrls = ({
  layerId,
  activeEntityTypes,
  connectivityBenchMarkByEntity,
  entityPageSelection,
  layerUtils,
  mapRoute,
  country,
  admin1Id,
  intervalByEntity,
  intervalUnitByEntity,
  countrySearch,
  entityRegistry,
}: Pick<
  ChangeLayerOptions,
  | 'activeEntityTypes'
  | 'connectivityBenchMarkByEntity'
  | 'countrySearch'
  | 'entityRegistry'
  | 'intervalByEntity'
  | 'intervalUnitByEntity'
  | 'layerUtils'
  | 'mapRoute'
  | 'country'
  | 'entityPageSelection'
> & { layerId: number | null; admin1Id?: number | null }) => {
  const countryParams = getCountryParams(!mapRoute.map, country?.id, admin1Id);
  const { entityTypes, allEntityTypes } = getMapRequestEntityTypes(
    activeEntityTypes,
    entityRegistry,
  );
  const isGlobalView = mapRoute.map;
  const requestEntityTypes = isGlobalView
    ? entityTypes
    : getEntityTypesWithLayerId({
      entityTypes,
      layerUtils,
    });
  if (!requestEntityTypes.length) return '';

  const entityParams =
    'entity_type__code=' +
    getEntityTypeCodeParam(requestEntityTypes, allEntityTypes);
  const url = isGlobalView ? CONNECTIVITY_URL : getDynamicUrl();
  const requestParams = generateEntityMapParams({
    entityTypes: requestEntityTypes,
    layerUtils,
    intervalByEntity,
    intervalUnitByEntity,
    connectivityBenchMarkByEntity,
    isGlobalView,
  });
  const normalizedParams = requestParams.startsWith('&')
    ? requestParams.slice(1)
    : requestParams;
  const countryFilterParams =
    !isGlobalView && countrySearch ? countrySearch : '';
  const duplicateLocationParams = getEntityDetailExclusionParam({
    entityPageSelection,
    mapRoute,
  });
  const query = [
    countryParams,
    entityParams,
    normalizedParams,
    countryFilterParams,
    duplicateLocationParams,
  ]
    .filter(Boolean)
    .join('&');
  return getBaseUrl(`${url}/?${query}&z={z}&x={x}&y={y}.mvt`);
};
export const getMapId = (id: number | null, prefix = ''): string => {
  if (id) return `${id}_layer${prefix}`;
  return '';
};

export const createSource = (
  { map, source = DEFAULT_SOURCE, url }: CreateSourceType,
  options: Partial<VectorSource>,
): void => {
  map.addSource(source, {
    tiles: [url],
    minzoom: 0,
    maxzoom: 18,
    ...options,
    type: 'vector',
  });
};

export const createSchoolSource = ({
  map,
  source = DEFAULT_SOURCE,
  schoolData,
}: CreateSourceType) => {
  map.addSource(source, {
    type: 'geojson',
    data: schoolData as unknown as GeoJSON.FeatureCollection,
  });
};

export const getAllSourceLayers = (map: Map, sourceId = DEFAULT_SOURCE) => {
  const layersFromSource = map
    .getStyle()
    .layers.filter((layer: any) => layer.source === sourceId);
  return layersFromSource;
};

export const checkSourceAvailable = (map: Map, sourceId: string): boolean => {
  const { sources } = map.getStyle();
  return !!sources && !!sources[sourceId];
};

export const deleteSourceAndLayers = ({
  map,
  sourceId = DEFAULT_SOURCE,
}: {
  map: Map;
  sourceId?: string;
}): void => {
  // remove click handlers
  removePreviewsMapClickHandlers(map, sourceId);

  if (!checkSourceAvailable(map, sourceId)) return;
  const { layers } = map.getStyle();
  layers?.forEach((layer) => {
    if ((layer as any).source === sourceId) {
      map.removeLayer(layer.id);
    }
  });
  map.removeSource(sourceId);
};

export const showLayer = (map: Map, id: string): void => {
  if (!map.getLayer(id)) return;
  map.setLayoutProperty(id, 'visibility', 'visible');
};

export const hideLayer = (map: Map, id: string): void => {
  if (!map.getLayer(id)) return;
  map.setLayoutProperty(id, 'visibility', 'none');
};

export const createCircleLayer = (
  map: Map,
  options: CircleLayer,
  layerBefore?: string,
) => {
  return map.addLayer(
    {
      minzoom: 0,
      ...options,
    },
    layerBefore && map.getLayer(layerBefore) ? layerBefore : '',
  );
};

const syncLayerZoomRange = (
  map: Map,
  id: string,
  options: Record<string, unknown>,
) => {
  if (typeof map.setLayerZoomRange !== 'function') return;
  const minzoom = typeof options.minzoom === 'number' ? options.minzoom : 0;
  const maxzoom = typeof options.maxzoom === 'number' ? options.maxzoom : 24;
  map.setLayerZoomRange(id, minzoom, maxzoom);
};

export type NonGovDotOptions = {
  engagedCountryIds: number[] | null;
  isCountryEngaged: boolean;
};

export const getNonGovDotColor = (
  color: string,
  {
    nonGovColor,
    isGlobalView,
    nonGovDots,
  }: {
    nonGovColor: string;
    isGlobalView: boolean;
    nonGovDots?: NonGovDotOptions;
  },
): string | unknown[] => {
  if (!nonGovDots) return color;
  if (!isGlobalView) {
    return nonGovDots.isCountryEngaged ? color : nonGovColor;
  }
  const { engagedCountryIds } = nonGovDots;
  if (!engagedCountryIds) return color;
  const colorByCountry = engagedCountryIds.length
    ? ['match', ['get', 'country_id'], engagedCountryIds, color, nonGovColor]
    : nonGovColor;
  // Tiles cached before the backend added `country_id` keep their usual colours.
  return ['case', ['has', 'country_id'], colorByCountry, color];
};

const DOT_COLOR_KEYS = [
  'connected',
  'not_connected',
  'unknown',
  'good',
  'moderate',
  'bad',
] as const;

// Every dot outside engaged countries is muted, whatever its status.
export const withNonGovDotColors = (
  paintData: StylePaintData,
  options: { isGlobalView: boolean; nonGovDots?: NonGovDotOptions },
): StylePaintData => {
  if (!options.nonGovDots) return paintData;
  const nonGovOptions = { ...options, nonGovColor: paintData.nonGov };
  // Mapbox accepts an expression wherever a colour string goes.
  return {
    ...paintData,
    ...Object.fromEntries(
      DOT_COLOR_KEYS.map((key) => [
        key,
        getNonGovDotColor(paintData[key], nonGovOptions),
      ]),
    ),
  } as StylePaintData;
};

/**
 * Reuse an existing layer only when it reads from the expected source.
 * Global and country views create status layers with the same id on different
 * sources; reusing the other view's layer would show it in place of the new one,
 * and it then disappears together with its own source (no status dots while the
 * layer is selected). Such a layer is removed, with its click handler, so the
 * caller re-creates it on `source`.
 * Returns true when the existing layer was reused.
 */
const reuseLayerOnSameSource = (
  map: Map,
  {
    id,
    source,
    options,
  }: { id: string; source: string; options: Record<string, unknown> },
): boolean => {
  const existingLayer = map.getLayer(id) as { source?: unknown } | undefined;
  if (!existingLayer) return false;
  if (!existingLayer.source || existingLayer.source === source) {
    syncLayerZoomRange(map, id, options);
    showLayer(map, id);
    return true;
  }
  unregisterEntityDotLayer(id);
  map.removeLayer(id);
  return false;
};

// Higher key draws on top, so few known dots are not hidden under many unknown ones.
const rankSortKey = (property: string, tiers: string[][]): Expression => [
  'match',
  ['get', property],
  ...tiers.flatMap((values, index) => [values, tiers.length - index]),
  0,
];

export const schoolStatusSortKey = rankSortKey(
  LayerDataProps.connectivityStatus.key,
  [
    [ConnectivityStatusDistribution.connected],
    [ConnectivityStatusDistribution.notConnected],
  ],
);

export const distributionSortKey = (property: string): Expression =>
  rankSortKey(property, [
    [ConnectivityDistribution.good],
    [ConnectivityDistribution.moderate],
    [
      ConnectivityDistribution.bad,
      ConnectivityDistribution.no,
      ConnectivityDistribution.noInternet,
    ],
  ]);

const getDistributionProperty = ({
  isLive,
  isDynamicLayer,
}: {
  isLive?: boolean;
  isDynamicLayer: boolean;
}) => {
  if (isDynamicLayer) return LayerDataProps.fieldStatus.key;
  return isLive ? LayerDataProps.connectivity.key : LayerDataProps.coverage.key;
};

export const createSchoolLayer = (
  map: Map,
  {
    id,
    source = DEFAULT_SOURCE,
    paintData,
    options,
    mapRoute,
    isMobile,
    entityConfig,
    nonGovDots,
  }: {
    id: string;
    source?: string;
    paintData: StylePaintData;
    options: Record<string, any>;
    mapRoute: ChangeLayerOptions['mapRoute'];
    isMobile: boolean;
    entityConfig?: EntityConfig;
    nonGovDots?: NonGovDotOptions;
  },
): void => {
  const connectivityStatusColors = withNonGovDotColors(paintData, {
    isGlobalView: mapRoute.map,
    nonGovDots,
  });
  const circleColor = [
    ...mapPaintData.connectivityStatus['circle-color'],
    ConnectivityStatusDistribution.connected,
    connectivityStatusColors.connected,
    ConnectivityStatusDistribution.notConnected,
    connectivityStatusColors.not_connected,
    ConnectivityStatusDistribution.unknown,
    connectivityStatusColors.unknown,
    connectivityStatusColors.unknown,
  ];
  if (reuseLayerOnSameSource(map, { id, source, options })) {
    if (nonGovDots) map.setPaintProperty(id, 'circle-color', circleColor as any);
    return;
  }

  const countryCode = $countryCode.getState();
  const currentCountryPaintData =
    CountryPaintData[
    countryCode?.toLowerCase() as keyof typeof CountryPaintData
    ];
  const paint = withEntityCircleRadius(
    {
      ...mapPaintData.connectivityStatus,
      ...currentCountryPaintData?.connectivityStatus,
      'circle-color': circleColor,
    } as unknown as CirclePaint,
    entityConfig,
  );
  createCircleLayer(map, {
    id,
    type: 'circle',
    source,
    minzoom: 0,
    paint,
    ...options,
    layout: {
      ...(options.layout as CircleLayout | undefined),
      'circle-sort-key': schoolStatusSortKey,
    },
  });

  unregisterEntityDotLayer(id, source);
  if (!mapRoute.map) {
    onClickOnSchoolDots(map, id, CONNECTIVITY_STATUS_SOURCE);
  }
};

/**
 * Create a symbol layer for non-circle entity types (health, etc.)
 * Uses text-field with a unicode symbol character from entity registry.
 * Colors are driven by connectivity_status, matching the same logic as createSchoolLayer.
 */
export const createEntitySymbolLayer = (
  map: Map,
  {
    id,
    symbol,
    source = DEFAULT_SOURCE,
    paintData,
    options,
    mapRoute,
    isMobile,
    entityConfig,
    nonGovDots,
  }: {
    id: string;
    symbol: string;
    source?: string;
    paintData: StylePaintData;
    options: Record<string, any>;
    mapRoute: ChangeLayerOptions['mapRoute'];
    isMobile: boolean;
    entityConfig?: EntityConfig;
    nonGovDots?: NonGovDotOptions;
  },
): void => {
  const connectivityStatusColors = withNonGovDotColors(paintData, {
    isGlobalView: mapRoute.map,
    nonGovDots,
  });
  // Build text-color expression matching the same connectivity_status logic as circle-color
  const textColor = [
    ...mapPaintData.connectivityStatus['circle-color'],
    ConnectivityStatusDistribution.connected,
    connectivityStatusColors.connected,
    ConnectivityStatusDistribution.notConnected,
    connectivityStatusColors.not_connected,
    ConnectivityStatusDistribution.unknown,
    connectivityStatusColors.unknown,
    connectivityStatusColors.unknown,
  ];
  if (reuseLayerOnSameSource(map, { id, source, options })) {
    if (nonGovDots) {
      map.setPaintProperty(id, 'text-color', textColor as any);
      map.setPaintProperty(id, 'text-halo-color', textColor as any);
    }
    return;
  }

  const {
    'source-layer': sourceLayer,
    filter: layerFilter,
    ...restOptions
  } = options;

  map.addLayer({
    id,
    type: 'symbol',
    source,
    minzoom: 0,
    layout: {
      'text-field': symbol,
      'text-size': getEntityTextSizeExpression(entityConfig),
      'text-allow-overlap': false,
      'text-ignore-placement': true,
    },
    paint: {
      'text-color': textColor as any,
      'text-opacity': 1,
      'text-halo-color': textColor as any,
      'text-halo-width': 0,
      'text-halo-blur': 0,
    },
    ...(sourceLayer ? { 'source-layer': sourceLayer } : {}),
    ...(layerFilter ? { filter: layerFilter } : {}),
    ...restOptions,
  });

  unregisterEntityDotLayer(id, source);
  if (!mapRoute.map) {
    onClickOnSchoolDots(map, id, source);
  }
};

const getConnectivityPaint = (
  colorsConnectivity: StylePaintData,
  isDynamicLayer: boolean,
) => {
  const countryCode = $countryCode.getState();
  const currentCountryPaintData =
    CountryPaintData[
    countryCode?.toLowerCase() as keyof typeof CountryPaintData
    ];
  return {
    ...mapPaintData.connectivity,
    ...currentCountryPaintData?.connectivity,
    'circle-color': [
      ...mapPaintData.connectivity['circle-color'],
      [
        'match',
        [
          'get',
          isDynamicLayer
            ? LayerDataProps.fieldStatus.key
            : LayerDataProps.connectivity.key,
        ],
        ConnectivityDistribution.good,
        colorsConnectivity.good,
        ConnectivityDistribution.moderate,
        colorsConnectivity.moderate,
        ConnectivityDistribution.bad,
        colorsConnectivity.bad,
        ConnectivityDistribution.unknown,
        colorsConnectivity.unknown,
        Colors.TRANSPARENT,
      ],
      Colors.TRANSPARENT,
    ],
  } as unknown as CirclePaint;
};

export const getCoveragePaint = (
  colors: StylePaintData,
  isDynamicLayer: boolean,
) => {
  return {
    ...mapPaintData.coverage,
    'circle-color': [
      ...mapPaintData.coverage['circle-color'],
      [
        'get',
        isDynamicLayer
          ? LayerDataProps.fieldStatus.key
          : LayerDataProps.coverage.key,
      ],
      ConnectivityDistribution.good,
      colors.good,
      ConnectivityDistribution.moderate,
      colors.moderate,
      ConnectivityDistribution.bad,
      colors.bad,
      ConnectivityDistribution.unknown,
      colors.unknown,
      colors.unknown, // Default color for other cases
    ],
  } as unknown as CirclePaint;
};

// eslint-disable-next-line consistent-return
const getPaintData = ({
  isLive,
  paintData,
  isDynamicLayer,
  isGlobalView,
  nonGovDots,
}: {
  isLive?: boolean;
  isDynamicLayer: boolean;
  paintData: StylePaintData;
  isGlobalView: boolean;
  nonGovDots?: NonGovDotOptions;
}): undefined | CirclePaint => {
  const colors = withNonGovDotColors(paintData, { isGlobalView, nonGovDots });
  if (isLive) {
    return getConnectivityPaint(colors, isDynamicLayer);
  } else {
    return getCoveragePaint(colors, isDynamicLayer);
  }
};

export const createSelectedLayer = (
  map: Map,
  {
    id,
    isDynamicLayer,
    source = DEFAULT_SOURCE,
    paintData,
    mapRoute,
    options,
    isLive,
    isMobile,
    entityConfig,
    nonGovDots,
  }: {
    id: string;
    isDynamicLayer: boolean;
    isLive?: boolean;
    source?: string;
    paintData: StylePaintData;
    options: Record<string, unknown>;
    isMobile: boolean;
    entityConfig?: EntityConfig;
    mapRoute: ChangeLayerOptions['mapRoute'];
    nonGovDots?: NonGovDotOptions;
  },
): void => {
  const selectedPaint = getPaintData({
    isLive,
    paintData,
    isDynamicLayer,
    isGlobalView: mapRoute.map,
    nonGovDots,
  });
  if (map.getLayer(id)) {
    syncLayerZoomRange(map, id, options);
    map.setLayoutProperty(id, 'visibility', 'visible');
    if (nonGovDots && selectedPaint) {
      map.setPaintProperty(id, 'circle-color', selectedPaint['circle-color']);
    }
    registerDevMultipleSchoolSameLocationHighlight({
      map,
      id,
      source,
      mapRoute,
      markerType: 'circle',
      options,
    });
    return;
  }
  const paint = withEntityCircleRadius(selectedPaint, entityConfig);

  createCircleLayer(
    map,
    {
      id,
      type: 'circle',
      source,
      minzoom: 0,
      paint,
      ...options,
      layout: {
        ...(options?.layout as CircleLayout | undefined),
        'circle-sort-key': distributionSortKey(
          getDistributionProperty({ isLive, isDynamicLayer }),
        ),
      },
    },
    getMapId(SCHOOL_LAYER_ID),
  );
  // create on click on dots;
  // clear click event before creating new layer;

  unregisterEntityDotLayer(id, source);
  registerDevMultipleSchoolSameLocationHighlight({
    map,
    id,
    source,
    mapRoute,
    markerType: 'circle',
    options,
    circleRadius: paint?.['circle-radius'],
  });
  if (!mapRoute.map) {
    onClickOnSchoolDots(map, id, source);
  }
};

export const createSelectedSymbolLayer = (
  map: Map,
  {
    id,
    symbol,
    isDynamicLayer,
    source = DEFAULT_SOURCE,
    paintData,
    mapRoute,
    options,
    isLive,
    isMobile,
    entityConfig,
    nonGovDots,
  }: {
    id: string;
    symbol: string;
    isDynamicLayer: boolean;
    isLive?: boolean;
    source?: string;
    paintData: StylePaintData;
    options: Record<string, unknown>;
    isMobile: boolean;
    entityConfig?: EntityConfig;
    mapRoute: ChangeLayerOptions['mapRoute'];
    nonGovDots?: NonGovDotOptions;
  },
): void => {
  const isAnimatedSymbol = Boolean(isLive);
  const symbolPulseScaleRange = getSymbolPulseScaleRange(entityConfig);
  const textSize = getEntityTextSizeExpression(
    entityConfig,
    isAnimatedSymbol ? symbolPulseScaleRange.minScale : 1,
  );
  const paint = getPaintData({
    isLive,
    paintData,
    isDynamicLayer,
    isGlobalView: mapRoute.map,
    nonGovDots,
  });
  const textColor =
    (paint as Record<string, unknown> | undefined)?.['circle-color'] ??
    paintData.unknown;
  const symbolTextColor = isAnimatedSymbol
    ? transparentSymbolColor
    : textColor;
  const initialHaloWidth = isAnimatedSymbol
    ? animateCircleConfig.symbolHaloActivationWidth
    : 0;
  if (map.getLayer(id)) {
    syncLayerZoomRange(map, id, options);
    map.setLayoutProperty(id, 'visibility', 'visible');
    map.setPaintProperty(id, 'text-color', symbolTextColor as any);
    map.setPaintProperty(id, 'text-halo-color', textColor as any);
    if (!isAnimatedSymbol) {
      map.setPaintProperty(id, 'text-opacity', 1);
      map.setPaintProperty(id, 'text-halo-width', 0);
      map.setPaintProperty(id, 'text-halo-blur', 0);
    }
    registerDevMultipleSchoolSameLocationHighlight({
      map,
      id,
      source,
      mapRoute,
      markerType: 'symbol',
      options,
      symbol,
      textSize,
    });
    return;
  }
  const {
    'source-layer': sourceLayer,
    filter: layerFilter,
    ...restOptions
  } = options;

  const layerBefore = getMapId(SCHOOL_LAYER_ID);
  map.addLayer(
    {
      id,
      type: 'symbol',
      source,
      minzoom: 0,
      layout: {
        'text-field': symbol,
        'text-size': textSize,
        'text-allow-overlap': false,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': symbolTextColor as any,
        'text-opacity': 1,
        'text-halo-color': textColor as any,
        'text-halo-width': initialHaloWidth,
        'text-halo-blur': 0,
      },
      ...(sourceLayer ? { 'source-layer': sourceLayer } : {}),
      ...(layerFilter ? { filter: layerFilter } : {}),
      ...restOptions,
    },
    layerBefore && map.getLayer(layerBefore) ? layerBefore : '',
  );

  unregisterEntityDotLayer(id, source);
  registerDevMultipleSchoolSameLocationHighlight({
    map,
    id,
    source,
    mapRoute,
    markerType: 'symbol',
    options,
    symbol,
    textSize,
  });
  if (!mapRoute.map) {
    onClickOnSchoolDots(map, id, source);
  }
};
export const filterCoverageList = (
  coverageFilter: Record<string, boolean>,
  isDynamicLayer = false,
): string[] => {
  const filterList = Object.keys(coverageFilter).filter(
    (keyName: string) => coverageFilter[keyName],
  );

  return [
    'in',
    isDynamicLayer
      ? LayerDataProps.fieldStatus.key
      : LayerDataProps.coverage.key,
  ].concat(filterList);
};

export const filterConnectivityList = (
  connectivitySpeedFilter: Record<string, boolean>,
  isDynamicLayer = false,
) => {
  const filterList = Object.keys(connectivitySpeedFilter).filter(
    (key) => connectivitySpeedFilter[key],
  );
  return [
    'all',
    ['==', 'is_rt_connected', true],
    [
      'in',
      isDynamicLayer
        ? LayerDataProps.fieldStatus.key
        : LayerDataProps.connectivity.key,
    ].concat(filterList),
  ];
};

export const filterSchoolStatus = (lengendsSelected: string[]) => {
  return ['in', LayerDataProps.connectivityStatus.key, ...lengendsSelected];
};

// Creates a worldview filtes for Mapbox Boundaries tilesets
export const wvFilter = (worldview = defaultWorldView) => {
  return [
    'any',
    ['==', 'all', ['get', 'worldview']],
    ['in', worldview, ['get', 'worldview']],
  ];
};

export const notHasDispute = (worldview = defaultWorldView) => {
  return ['all', ['!', ['has', 'dispute']], wvFilter(worldview)];
};
export const filterCountry = (
  countryCode: string,
  operator = '==',
  worldView?: string,
) => {
  // Create a filter expression for the boundary layer using the country and worldview selection
  if (!countryCode) return [];

  return [
    'all',
    [operator, ['get', 'iso_3166_1'], countryCode],
    wvFilter(worldView),
  ];
};

export const matchCountryFilter = (countryCode: string, options: string[]) => {
  return ['match', ['get', 'iso_3166_1'], [countryCode], ...options];
};

export const matchAdminFilter = (
  code: string,
  state: string,
  color: string,
) => {
  return ['case', ['==', ['feature-state', state], code], color, 'transparent'];
};

export const findLayer = (features: MapboxGeoJSONFeature[], id: string) => {
  return features.find((feature) => feature.layer.id === id);
};

export const getInterpolatedValue = (
  stops: [number, number][],
  zoom: number,
): number | undefined => {
  const len = stops.length;

  if (len === 0) throw new Error('Stops array cannot be empty');

  // If zoom is before the first stop, return the first value
  if (zoom <= stops[0][0]) return stops[0][1];

  // If zoom is after the last stop, return the last value
  if (zoom >= stops[len - 1][0]) return stops[len - 1][1];

  // Find the zoom interval the current zoom falls into
  for (let i = 0; i < len - 1; i++) {
    const [z1, v1] = stops[i];
    const [z2, v2] = stops[i + 1];

    if (zoom === z1) return v1;
    if (zoom > z1 && zoom < z2) {
      const t = (zoom - z1) / (z2 - z1); // linear interpolation factor
      return v1 + t * (v2 - v1);
    }
  }
};


export const getCircleMaxZoom = ({
  countryCode,
  isGlobalView = false,
}: {
  countryCode?: string | null;
  isGlobalView?: boolean;
}): number => {
  const normalizedCountryCode = countryCode?.trim().toLowerCase();
  const configuredZoom =
    !isGlobalView && normalizedCountryCode
      ? (CIRCLE_MAX_ZOOM_CONFIG.byCountryCode[normalizedCountryCode] ??
        CIRCLE_MAX_ZOOM_CONFIG.default)
      : CIRCLE_MAX_ZOOM_CONFIG.default;

  if (!Number.isFinite(configuredZoom)) {
    return CIRCLE_MAX_ZOOM_CONFIG.default;
  }
  return Math.min(Math.max(configuredZoom, 0), maxZoom);
};

export const getSymbolMinZoom = (circleMaxZoom: number): number => {
  const configuredOffset = CIRCLE_MAX_ZOOM_CONFIG.symbolPreloadZoomOffset;
  const preloadOffset = Number.isFinite(configuredOffset)
    ? Math.max(configuredOffset, 0)
    : 0;

  return Math.max(circleMaxZoom - preloadOffset, 0);
};
