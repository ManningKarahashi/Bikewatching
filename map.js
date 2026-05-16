// ── Imports ──────────────────────────────────────────────────────────────────

import mapboxgl from 'https://cdn.jsdelivr.net/npm/mapbox-gl@2.15.0/+esm';
import * as d3   from 'https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm';

// ── Mapbox setup ──────────────────────────────────────────────────────────────

// TODO: Replace with your own Mapbox public access token from
//       https://account.mapbox.com → Tokens
mapboxgl.accessToken = 'pk.eyJ1IjoibWthcmFoYXNoaSIsImEiOiJjbXA3bzB6anUwNDF3MnNwcjdhd2dmM2I2In0.W3gL-lC2OppPtrZFmLk1BA';

const map = new mapboxgl.Map({
  container: 'map',                            // id of the <div> in index.html
  style:     'mapbox://styles/mapbox/streets-v12',
  center:    [-71.09415, 42.36027],            // [longitude, latitude]
  zoom:      12,
  minZoom:   5,
  maxZoom:   18,
});

// ── D3 SVG overlay ────────────────────────────────────────────────────────────

const svg = d3.select('#map').select('svg');

// ── Pre-bucketed trips (1 bucket per minute of the day) ───────────────────────

let departuresByMinute = Array.from({ length: 1440 }, () => []);
let arrivalsByMinute   = Array.from({ length: 1440 }, () => []);

// ── Scales ────────────────────────────────────────────────────────────────────

// Maps departure-ratio [0, 1] → discrete step {0, 0.5, 1} for colour mixing
const stationFlow = d3.scaleQuantize().domain([0, 1]).range([0, 0.5, 1]);

// Maps total-traffic → circle radius  (domain set after data loads)
const radiusScale = d3.scaleSqrt().range([0, 25]);

// ── Shared state ──────────────────────────────────────────────────────────────

let timeFilter = -1;   // -1 = no filter  |  0–1439 = minutes since midnight

// ── Helper: project station lon/lat → SVG pixel coordinates ──────────────────

function getCoords(station) {
  const point      = new mapboxgl.LngLat(+station.lon, +station.lat);
  const { x, y }  = map.project(point);
  return { cx: x, cy: y };
}

// ── Helper: format minutes-since-midnight → "HH:MM AM/PM" ────────────────────

function formatTime(minutes) {
  const date = new Date(0, 0, 0, 0, minutes);
  return date.toLocaleString('en-US', { timeStyle: 'short' });
}

// ── Helper: Date → minutes since midnight ─────────────────────────────────────

function minutesSinceMidnight(date) {
  return date.getHours() * 60 + date.getMinutes();
}

// ── Helper: retrieve trips within ±60 min of the selected time ───────────────
//   Uses the pre-bucketed arrays for O(1) lookup instead of scanning all trips.

function filterByMinute(tripsByMinute, minute) {
  if (minute === -1) {
    return tripsByMinute.flat();   // no filter → return everything
  }

  // Normalise to [0, 1439] and handle wrap-around midnight
  const minMinute = (minute - 60 + 1440) % 1440;
  const maxMinute = (minute + 60) % 1440;

  if (minMinute > maxMinute) {
    // Window crosses midnight: take tail + head
    return departuresByMinute === tripsByMinute
      ? departuresByMinute.slice(minMinute).concat(departuresByMinute.slice(0, maxMinute)).flat()
      : arrivalsByMinute.slice(minMinute).concat(arrivalsByMinute.slice(0, maxMinute)).flat();
  }
  return tripsByMinute.slice(minMinute, maxMinute).flat();
}

// ── Core traffic computation ──────────────────────────────────────────────────
//   Returns the stations array with arrivals / departures / totalTraffic added.

function computeStationTraffic(stations, tf = -1) {
  const departures = d3.rollup(
    filterByMinute(departuresByMinute, tf),
    (v) => v.length,
    (d) => d.start_station_id,
  );

  const arrivals = d3.rollup(
    filterByMinute(arrivalsByMinute, tf),
    (v) => v.length,
    (d) => d.end_station_id,
  );

  return stations.map((station) => {
    const id = station.short_name;
    station.arrivals     = arrivals.get(id)   ?? 0;
    station.departures   = departures.get(id) ?? 0;
    station.totalTraffic = station.arrivals + station.departures;
    return station;
  });
}

// ── Map load ──────────────────────────────────────────────────────────────────

map.on('load', async () => {

  // ── Step 2: Bike lanes ─────────────────────────────────────────────────────

  // Boston bike lanes
  map.addSource('boston_route', {
    type: 'geojson',
    data: 'https://bostonopendata-boston.opendata.arcgis.com/datasets/boston::existing-bike-network-2022.geojson',
  });

  map.addLayer({
    id:     'boston-bike-lanes',
    type:   'line',
    source: 'boston_route',
    paint: {
      'line-color':   '#32D400',
      'line-width':   3,
      'line-opacity': 0.5,
    },
  });

  // Cambridge bike lanes
  map.addSource('cambridge_route', {
    type: 'geojson',
    data: 'https://raw.githubusercontent.com/cambridgegis/cambridgegis_data/main/Recreation/Bike_Facilities/RECREATION_BikeFacilities.geojson',
  });

  map.addLayer({
    id:     'cambridge-bike-lanes',
    type:   'line',
    source: 'cambridge_route',
    paint: {
      'line-color':   '#32D400',
      'line-width':   3,
      'line-opacity': 0.5,
    },
  });

  // ── Step 3 / 4: Load station + trip data ───────────────────────────────────

  // Station JSON
  let jsonData;
  try {
    jsonData = await d3.json('https://dsc106.com/labs/lab07/data/bluebikes-stations.json');
  } catch (err) {
    console.error('Failed to load station data:', err);
    return;
  }

  // Trip CSV — parse dates and bucket by minute while loading
  await d3.csv(
    'https://dsc106.com/labs/lab07/data/bluebikes-traffic-2024-03.csv',
    (trip) => {
      trip.started_at = new Date(trip.started_at);
      trip.ended_at   = new Date(trip.ended_at);

      const startMin = minutesSinceMidnight(trip.started_at);
      const endMin   = minutesSinceMidnight(trip.ended_at);

      departuresByMinute[startMin].push(trip);
      arrivalsByMinute[endMin].push(trip);

      return trip;
    },
  );

  // Compute initial (unfiltered) traffic for every station
  let stations = computeStationTraffic(jsonData.data.stations);

  // Set the radius scale domain now that we know the data range
  radiusScale.domain([0, d3.max(stations, (d) => d.totalTraffic)]);

  // ── Step 3.3 + 4: Draw station circles ────────────────────────────────────

  const circles = svg
    .selectAll('circle')
    .data(stations, (d) => d.short_name)   // key by station id
    .enter()
    .append('circle')
    .attr('r',            (d) => radiusScale(d.totalTraffic))
    .attr('stroke',       'white')
    .attr('stroke-width', 1)
    .style('--departure-ratio', (d) =>
      stationFlow(d.totalTraffic === 0 ? 0.5 : d.departures / d.totalTraffic),
    )
    .each(function (d) {
      // Browser tooltip (title element)
      d3.select(this)
        .append('title')
        .text(
          `${d.totalTraffic} trips (${d.departures} departures, ${d.arrivals} arrivals)`,
        );
    });

  // ── Position helpers ───────────────────────────────────────────────────────

  function updatePositions() {
    circles
      .attr('cx', (d) => getCoords(d).cx)
      .attr('cy', (d) => getCoords(d).cy);
  }

  // Initial position
  updatePositions();

  // Keep circles aligned when the map moves
  map.on('move',    updatePositions);
  map.on('zoom',    updatePositions);
  map.on('resize',  updatePositions);
  map.on('moveend', updatePositions);

  // ── Step 5: Scatter-plot update (called when slider moves) ─────────────────

  function updateScatterPlot(tf) {
    const filteredStations = computeStationTraffic(stations, tf);

    // Expand circle range when filtered so sparse data remains visible
    radiusScale.range(tf === -1 ? [0, 25] : [3, 50]);

    circles
      .data(filteredStations, (d) => d.short_name)
      .join('circle')
      .attr('r', (d) => radiusScale(d.totalTraffic))
      .style('--departure-ratio', (d) =>
        stationFlow(d.totalTraffic === 0 ? 0.5 : d.departures / d.totalTraffic),
      )
      .each(function (d) {
        d3.select(this)
          .select('title')
          .text(
            `${d.totalTraffic} trips (${d.departures} departures, ${d.arrivals} arrivals)`,
          );
      });
  }

  // ── Step 5: Time slider wiring ─────────────────────────────────────────────

  const timeSlider   = document.getElementById('time-slider');
  const selectedTime = document.getElementById('selected-time');
  const anyTimeLabel = document.getElementById('any-time');

  function updateTimeDisplay() {
    timeFilter = Number(timeSlider.value);

    if (timeFilter === -1) {
      selectedTime.textContent       = '';
      anyTimeLabel.style.display     = 'block';
    } else {
      selectedTime.textContent       = formatTime(timeFilter);
      anyTimeLabel.style.display     = 'none';
    }

    updateScatterPlot(timeFilter);
  }

  timeSlider.addEventListener('input', updateTimeDisplay);
  updateTimeDisplay();   // render initial state
});