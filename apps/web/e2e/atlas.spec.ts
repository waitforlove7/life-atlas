import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const API_URL = process.env.E2E_API_URL || 'http://127.0.0.1:8001';
const TEST_PREFIX = 'E2E ';

const INITIAL_CENTER = { lng: 16, lat: 20 };
const INITIAL_ZOOM = 1.55;
const VIEWPORT = { width: 1280, height: 800 };

interface PlaceRecord {
  id: string;
  name: string;
  longitude: number;
  latitude: number;
  status: string;
  country: string;
  country_iso: string;
  province: string;
  province_code: string;
  albums?: Array<{ id: string; image_url: string }>;
}

/**
 * Project a WGS84 coordinate onto the 1280x800 MapLibre canvas at its initial world camera.
 */
function projectInitialWorldPoint(lng: number, lat: number): { x: number; y: number } {
  const worldSize = 512 * Math.pow(2, INITIAL_ZOOM);
  const mercX = (lon: number) => ((lon + 180) / 360) * worldSize;
  const mercY = (latitude: number) => {
    const rad = (latitude * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * worldSize;
  };
  return {
    x: Math.round(VIEWPORT.width / 2 + (mercX(lng) - mercX(INITIAL_CENTER.lng))),
    y: Math.round(VIEWPORT.height / 2 + (mercY(lat) - mercY(INITIAL_CENTER.lat))),
  };
}

/**
 * Build a minimal valid 1x1 JPEG containing an APP1 Exif marker so we can verify
 * end-to-end that the API accepts the upload and strips EXIF metadata before saving.
 */
function buildTinyJpegWithExif(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  // Minimal APP1 segment carrying "Exif\0\0" + valid little-endian TIFF header with 0 IFD entries.
  const exifPayload = Buffer.from([
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, // TIFF header
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // 0 entries + next IFD 0
  ]);
  const app1Length = Buffer.alloc(2);
  app1Length.writeUInt16BE(exifPayload.length + 2, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Length, exifPayload]);

  // Minimal 1x1 baseline grayscale JPEG body (DQT + SOF0 + DHT + SOS + EOI).
  const body = Buffer.from(
    'ffdb0043000302020302020303030304030304050805050404050a070706080c0a0c0c0b0a0b0b0d0e12100d0e110e0b0b1016101113141515150c0f171816141812141514' +
      'ffc0000b080001000101011100' +
      'ffc40014000100000000000000000000000000000009' +
      'ffc40014100100000000000000000000000000000000' +
      'ffda0008010100003f00d2cf20ffd9',
    'hex',
  );
  return Buffer.concat([soi, app1, body]);
}

async function deleteE2EPlaces(request: APIRequestContext): Promise<void> {
  const res = await request.get(`${API_URL}/places?limit=2000`);
  if (!res.ok()) return;
  const items = (await res.json()) as PlaceRecord[];
  for (const item of items) {
    if (item.name.startsWith(TEST_PREFIX)) {
      await request.delete(`${API_URL}/places/${item.id}`);
    }
  }
}

async function createPlaceViaApi(
  request: APIRequestContext,
  payload: Record<string, unknown>,
): Promise<PlaceRecord> {
  const res = await request.post(`${API_URL}/places`, { data: payload });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as PlaceRecord;
}

async function waitForAtlasReady(page: Page): Promise<void> {
  const countriesLoaded = page.waitForResponse(
    (resp) => resp.url().includes('/data/countries.geojson') && resp.status() === 200,
  );
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Life Atlas' })).toBeVisible();
  await expect(page.getByText('Loading atlas...')).toBeHidden({ timeout: 20_000 });
  await countriesLoaded;
  await expect(page.locator('#map canvas')).toBeVisible();
  // Give MapLibre a short frame window to paint initial vector layers.
  await page.waitForTimeout(500);
}

test.describe.serial('Life Atlas end-to-end workflows', () => {
  let eiffelPlace: PlaceRecord;
  let tokyoPlace: PlaceRecord;

  test.beforeAll(async ({ request }) => {
    const ready = await request.get(`${API_URL}/ready`);
    expect(ready.status(), 'API /ready must be healthy before E2E').toBe(200);

    await deleteE2EPlaces(request);

    eiffelPlace = await createPlaceViaApi(request, {
      name: `${TEST_PREFIX}Eiffel Tower`,
      longitude: 2.2945,
      latitude: 48.8584,
      status: 'visited',
      visits: ['2025-01-10'],
      country_name: 'France',
      country_iso: 'FRA',
      province_name: 'Paris',
      province_code: 'FR-75',
    });

    tokyoPlace = await createPlaceViaApi(request, {
      name: `${TEST_PREFIX}Tokyo Tower`,
      longitude: 139.7454,
      latitude: 35.6586,
      status: 'wishlist',
      visits: [],
      country_name: 'Japan',
      country_iso: 'JPN',
      province_name: 'Tokyo',
      province_code: 'JP-13',
    });
  });

  test.afterAll(async ({ request }) => {
    await deleteE2EPlaces(request);
  });

  test('drills down from world to country and province and navigates back', async ({ page }) => {
    await waitForAtlasReady(page);

    // Click mainland China (large polygon far from top masthead and pins).
    const chinaPoint = projectInitialWorldPoint(104, 34);
    const admin1Response = page.waitForResponse(
      (resp) => resp.url().includes('/data/admin1/CHN.geojson') && resp.status() === 200,
    );
    await page.locator('#map').click({ position: chinaPoint });
    await admin1Response;

    const nav = page.getByRole('navigation', { name: 'Map level' }).first();
    await expect(nav.getByRole('button', { name: /China/i })).toBeVisible();

    // Wait for fitBounds animation, then click map center to drill into a province.
    await page.waitForTimeout(900);
    await page.locator('#map').click({ position: { x: 640, y: 400 } });
    await expect(nav.locator('span').last()).toBeVisible();

    // Verify top-left card widens smoothly without pushing "Add place" outside the card.
    await page.waitForTimeout(320);
    const panelBox = await page.locator('[data-atlas-panel="true"]').boundingBox();
    const addBtnBox = await page.getByRole('button', { name: 'Add place' }).boundingBox();
    expect(panelBox).toBeTruthy();
    expect(addBtnBox).toBeTruthy();
    expect(addBtnBox!.x + addBtnBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width);

    // Return to World view via breadcrumb.
    await nav.getByRole('button', { name: 'World' }).click();
    await expect(nav.getByRole('button', { name: 'World' })).toBeDisabled();
  });

  test('right-clicks on map to prefill coordinates, auto-match via PostGIS, and create a place', async ({
    page,
    request,
  }) => {
    await waitForAtlasReady(page);

    // Right-click in mainland China (away from pins and floating UI).
    const targetPoint = projectInitialWorldPoint(104, 34);
    await page.locator('#map').click({ button: 'right', position: targetPoint });

    const menu = page.getByRole('menu', { name: 'Map location actions' });
    await expect(menu).toBeVisible();

    const lookupPromise = page.waitForResponse(
      (resp) => resp.url().includes('/geo/lookup') && resp.status() === 200,
    );
    await menu.getByRole('menuitem', { name: 'Add place here' }).click();

    const dialog = page.getByRole('dialog', { name: 'Add place' });
    await expect(dialog).toBeVisible();
    await lookupPromise;

    // Coordinates are prefilled and Country + Province are matched automatically via PostGIS.
    await expect(dialog.getByLabel('Longitude', { exact: true })).not.toHaveValue('');
    await expect(dialog.getByLabel('Latitude', { exact: true })).not.toHaveValue('');
    await expect(dialog.getByLabel(/^Country/)).toHaveValue('CHN');
    await expect(dialog.getByLabel(/^Province/)).not.toHaveValue('');

    const createPromise = page.waitForResponse(
      (resp) =>
        resp.url().endsWith('/places') &&
        resp.request().method() === 'POST' &&
        resp.status() === 201,
    );
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(`${TEST_PREFIX}Right Click Spot`);
    await dialog.getByRole('button', { name: 'Save place' }).click();
    await createPromise;
    await expect(dialog).toBeHidden();

    // Confirm persisted in backend API.
    const verifyRes = await request.get(`${API_URL}/places`, {
      params: { q: `${TEST_PREFIX}Right Click Spot` },
    });
    expect(verifyRes.status()).toBe(200);
    const matched = (await verifyRes.json()) as PlaceRecord[];
    expect(matched).toHaveLength(1);
    expect(matched[0].country_iso).toBe('CHN');
  });

  test('filters places through backend GET /places?q=&status= and updates visible count', async ({
    page,
  }) => {
    await waitForAtlasReady(page);

    await page.getByRole('button', { name: 'Search' }).first().click();
    const filterBar = page.locator('#atlas-filter-bar');
    await expect(filterBar).toBeVisible();

    const searchResp = page.waitForResponse(
      (resp) =>
        resp.url().includes('/places?') &&
        resp.url().includes('q=E2E+Eiffel') &&
        resp.status() === 200,
    );
    await filterBar.getByLabel('Search places').fill(`${TEST_PREFIX}Eiffel`);
    await searchResp;
    await expect(filterBar.getByText(/^1 of \d+$/)).toBeVisible();

    // Adding Wishlist filter excludes the visited Eiffel Tower via backend query.
    const statusResp = page.waitForResponse(
      (resp) =>
        resp.url().includes('/places?') &&
        resp.url().includes('status=wishlist') &&
        resp.status() === 200,
    );
    await filterBar.getByRole('button', { name: 'Wishlist' }).click();
    await statusResp;
    await expect(filterBar.getByText(/^0 of \d+$/)).toBeVisible();

    await filterBar.getByRole('button', { name: 'Clear' }).click();
    await expect(filterBar.getByLabel('Search places')).toHaveValue('');

    // Opening Stats switches inside the same unified top-left card without overlapping MapLegend.
    const panel = page.locator('[data-atlas-panel="true"]');
    const legend = page.getByLabel('Map key and appearance');
    await page.getByRole('button', { name: 'Stats' }).first().click();
    const statsDialog = page.getByRole('dialog', { name: 'Atlas statistics' });
    await expect(statsDialog).toBeVisible();
    await page.waitForTimeout(320);

    const panelBox = await panel.boundingBox();
    const legendBox = await legend.boundingBox();
    expect(panelBox).toBeTruthy();
    expect(legendBox).toBeTruthy();
    expect(panelBox!.x).toBeLessThanOrEqual(20);
    expect(panelBox!.y).toBeLessThanOrEqual(20);
    expect(panelBox!.width).toBeGreaterThanOrEqual(630);
    expect(panelBox!.y + panelBox!.height).toBeLessThan(legendBox!.y);

    // Pressing Escape smoothly collapses the dropdown back to a compact top-left bar.
    await page.keyboard.press('Escape');
    await expect(statsDialog).toBeHidden();
    await page.waitForTimeout(320);
    const collapsedBox = await panel.boundingBox();
    expect(collapsedBox).toBeTruthy();
    expect(collapsedBox!.width).toBeLessThan(600);
  });

  test('streams AI SSE response with tool progress and saves HITL proposal card to backend', async ({
    page,
    request,
  }) => {
    await waitForAtlasReady(page);

    const ssePayload = [
      `event: tool_start\ndata: ${JSON.stringify({
        name: 'propose_create_place',
        arguments: { name: `${TEST_PREFIX}AI Louvre`, longitude: 2.3376, latitude: 48.8606 },
      })}\n\n`,
      `event: tool_end\ndata: ${JSON.stringify({
        trace: {
          name: 'propose_create_place',
          arguments: { name: `${TEST_PREFIX}AI Louvre`, longitude: 2.3376, latitude: 48.8606 },
          result_count: 1,
          summary: `Prepared create_place proposal for '${TEST_PREFIX}AI Louvre' (not saved)`,
        },
      })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ content: 'Prepared a confirmation card ' })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ content: 'for E2E AI Louvre.' })}\n\n`,
      `event: done\ndata: ${JSON.stringify({
        reply: 'Prepared a confirmation card for E2E AI Louvre.',
        degraded: false,
        highlight_place_ids: [],
        proposals: [
          {
            id: 'e2e-proposal-1',
            kind: 'create_place',
            summary: `Add visited place '${TEST_PREFIX}AI Louvre' in Paris, France`,
            data: {
              name: `${TEST_PREFIX}AI Louvre`,
              longitude: 2.3376,
              latitude: 48.8606,
              status: 'visited',
              visit_date: '2025-05-15',
              description: 'Proposed via SSE E2E test',
              country_name: 'France',
              country_iso: 'FRA',
              province_name: 'Paris',
              province_code: 'FR-75',
            },
          },
        ],
        tool_calls: [
          {
            name: 'propose_create_place',
            arguments: { name: `${TEST_PREFIX}AI Louvre`, longitude: 2.3376, latitude: 48.8606 },
            result_count: 1,
            summary: `Prepared create_place proposal for '${TEST_PREFIX}AI Louvre' (not saved)`,
          },
        ],
      })}\n\n`,
    ].join('');

    await page.route('**/ai/chat/stream', async (route) => {
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
        body: ssePayload,
      });
    });

    await page.getByRole('button', { name: 'Assistant' }).first().click();
    const assistantDrawer = page.getByRole('dialog', { name: 'Atlas assistant' });
    await expect(assistantDrawer).toBeVisible();

    await assistantDrawer.getByLabel('Message assistant').fill('Add E2E AI Louvre in Paris');
    await assistantDrawer.getByRole('button', { name: 'Send' }).click();

    await expect(
      assistantDrawer.getByText('Prepared a confirmation card for E2E AI Louvre.'),
    ).toBeVisible();
    await expect(assistantDrawer.getByText('Proposed new place')).toBeVisible();

    // Confirm card -> hits REAL FastAPI POST /places + PostGIS backend.
    const createResp = page.waitForResponse(
      (resp) =>
        resp.url().endsWith('/places') &&
        resp.request().method() === 'POST' &&
        resp.status() === 201,
    );
    await assistantDrawer.getByRole('button', { name: 'Confirm and save' }).click();
    await createResp;

    await expect(
      assistantDrawer.getByText(`Saved ${TEST_PREFIX}AI Louvre to your atlas.`),
    ).toBeVisible();
    await expect(page.getByText('Highlighting 1 place')).toBeVisible();

    // Close assistant and verify place exists in backend.
    await assistantDrawer.getByRole('button', { name: 'Close assistant' }).click();
    const res = await request.get(`${API_URL}/places`, {
      params: { q: `${TEST_PREFIX}AI Louvre` },
    });
    expect(((await res.json()) as PlaceRecord[]).length).toBe(1);
  });

  test('edits coordinates to re-match region via PostGIS and strips EXIF on photo upload', async ({
    page,
    request,
  }) => {
    await waitForAtlasReady(page);

    // Use mocked AI highlight to deterministically center the map on E2E Right Click Spot.
    const lookupRes = await request.get(`${API_URL}/places`, {
      params: { q: `${TEST_PREFIX}Right Click Spot` },
    });
    const [spot] = (await lookupRes.json()) as PlaceRecord[];
    expect(spot).toBeTruthy();

    await page.route('**/ai/chat/stream', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
        body: `event: done\ndata: ${JSON.stringify({
          reply: `Found ${spot.name}.`,
          degraded: false,
          highlight_place_ids: [spot.id],
          proposals: [],
          tool_calls: [],
        })}\n\n`,
      });
    });

    await page.getByRole('button', { name: 'Assistant' }).first().click();
    const assistantDrawer = page.getByRole('dialog', { name: 'Atlas assistant' });
    await assistantDrawer.getByLabel('Message assistant').fill('Focus test spot');
    await assistantDrawer.getByRole('button', { name: 'Send' }).click();

    // Clicking "Show on map (1)" keeps Assistant open on desktop and pads the camera left so
    // the highlighted pin centers in the visible right half of the map (x ≈ 952, y = 400).
    const bboxResp = page.waitForResponse(
      (resp) =>
        resp.url().includes('/places?') &&
        resp.url().includes('bbox=') &&
        resp.status() === 200,
    );
    await assistantDrawer.getByRole('button', { name: 'Show on map (1)' }).click();
    await bboxResp;

    await expect(assistantDrawer).toBeVisible();
    await page.waitForTimeout(300);

    // Click the highlighted pin in the visible right half -> smoothly switches top-left card to Place details.
    await page.locator('#map').click({ position: { x: 952, y: 400 } });

    const detailDrawer = page.getByRole('dialog', { name: 'Place details' });
    await expect(detailDrawer).toBeVisible();
    await expect(assistantDrawer).toBeHidden();
    await expect(detailDrawer.getByRole('heading', { name: spot.name })).toBeVisible();

    // Move coordinates to Tokyo (near E2E Tokyo Tower) and save -> PostGIS re-matches region.
    const patchPromise = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/places/${spot.id}`) &&
        resp.request().method() === 'PATCH' &&
        resp.status() === 200,
    );
    await detailDrawer.getByLabel('Longitude', { exact: true }).fill('139.75');
    await detailDrawer.getByLabel('Latitude', { exact: true }).fill('35.66');
    await detailDrawer.getByRole('button', { name: 'Save changes' }).click();
    await patchPromise;

    await expect(detailDrawer.getByText(/Tokyo, Japan/i)).toBeVisible();
    await expect(detailDrawer.getByText(tokyoPlace.name)).toBeVisible();

    // Upload JPEG carrying an EXIF APP1 segment and verify the server strips EXIF bytes.
    const jpegWithExif = buildTinyJpegWithExif();
    expect(jpegWithExif.includes(Buffer.from('Exif\0\0'))).toBe(true);

    const uploadPromise = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/places/${spot.id}/albums`) &&
        resp.request().method() === 'POST' &&
        resp.status() === 201,
    );
    await detailDrawer.locator('input[type="file"]').setInputFiles({
      name: 'gps-sample.jpg',
      mimeType: 'image/jpeg',
      buffer: jpegWithExif,
    });
    await detailDrawer.getByRole('button', { name: 'Upload' }).click();
    const uploadResp = await uploadPromise;
    const uploadedAlbum = (await uploadResp.json()) as { image_url: string };

    await expect(detailDrawer.getByText('Photos (1)')).toBeVisible();

    const storedImage = await request.get(`${API_URL}${uploadedAlbum.image_url}`);
    expect(storedImage.status()).toBe(200);
    const storedBytes = await storedImage.body();
    expect(storedBytes.includes(Buffer.from('Exif\0\0'))).toBe(false);

    // Ensure baseline eiffelPlace remained untouched.
    const eiffelCheck = await request.get(`${API_URL}/places/${eiffelPlace.id}`);
    expect(eiffelCheck.status()).toBe(200);
  });
});
