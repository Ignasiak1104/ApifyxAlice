const APIFY_API_BASE = 'https://api.apify.com/v2';
const APIFY_ACTOR_ID = 'pratikdani~linkedin-people-profile-scraper';
const POLL_INTERVAL_MS = 3000;
const MAX_POLL_ATTEMPTS = 20;

const jsonResponse = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const wait = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

const getInput = (event) => {
  if (!event.body) {
    return {};
  }

  try {
    return JSON.parse(event.body);
  } catch {
    return null;
  }
};

const normalizeUrls = (urls) => {
  if (!Array.isArray(urls)) {
    return [];
  }

  return urls
    .map((url) => (typeof url === 'string' ? url.trim() : ''))
    .filter(Boolean);
};

const getInputFromQuery = (event) => {
  const query = event.queryStringParameters ?? {};
  const singleUrl = typeof query.url === 'string' ? query.url.trim() : '';

  if (!singleUrl) {
    return {
      error: 'Dla GET podaj parametr query: ?url=https://www.linkedin.com/in/twoj-profil/',
    };
  }

  const maxItemsRaw = Number(query.maxItems);
  const maxItems = Number.isFinite(maxItemsRaw) && maxItemsRaw > 0 ? maxItemsRaw : 1;

  return {
    payload: {
      profileUrls: [singleUrl],
      maxItems,
    },
  };
};

const getRunInputFromBody = (input) => {
  const profileUrls = normalizeUrls(input.profileUrls ?? input.urls ?? input.linkedinUrls);

  if (profileUrls.length === 0) {
    return { error: 'Body musi zawierać profileUrls (tablica URL-i LinkedIn).' };
  }

  const maxItems = Number.isFinite(input.maxItems) ? Number(input.maxItems) : profileUrls.length;

  return {
    payload: {
      profileUrls,
      maxItems,
    },
  };
};

const runActor = async (token, payload) => {
  const runResponse = await fetch(
    `${APIFY_API_BASE}/acts/${APIFY_ACTOR_ID}/runs?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );

  if (!runResponse.ok) {
    const details = await runResponse.text();
    throw new Error(`Nie udało się uruchomić aktora Apify (${runResponse.status}): ${details}`);
  }

  const runData = await runResponse.json();
  return runData.data;
};

const waitForFinish = async (token, runId) => {
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    const statusResponse = await fetch(
      `${APIFY_API_BASE}/actor-runs/${runId}?token=${encodeURIComponent(token)}`,
    );

    if (!statusResponse.ok) {
      const details = await statusResponse.text();
      throw new Error(`Nie udało się sprawdzić statusu runa (${statusResponse.status}): ${details}`);
    }

    const statusData = await statusResponse.json();
    const run = statusData.data;

    if (run.status === 'SUCCEEDED') {
      return run;
    }

    if (['FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) {
      throw new Error(`Run zakończył się statusem ${run.status}.`);
    }

    await wait(POLL_INTERVAL_MS);
  }

  throw new Error('Przekroczono czas oczekiwania na wynik Apify.');
};

const getDatasetItems = async (token, datasetId) => {
  const datasetResponse = await fetch(
    `${APIFY_API_BASE}/datasets/${datasetId}/items?clean=true&token=${encodeURIComponent(token)}`,
  );

  if (!datasetResponse.ok) {
    const details = await datasetResponse.text();
    throw new Error(`Nie udało się pobrać danych z datasetu (${datasetResponse.status}): ${details}`);
  }

  return datasetResponse.json();
};

export const handler = async (event) => {
  if (!['POST', 'GET'].includes(event.httpMethod)) {
    return jsonResponse(405, { error: 'Dozwolone metody: GET i POST.' });
  }

  const token = process.env.APIFY_TOKEN;

  if (!token) {
    return jsonResponse(500, { error: 'Brakuje zmiennej środowiskowej APIFY_TOKEN.' });
  }

  let runInput;

  if (event.httpMethod === 'GET') {
    runInput = getInputFromQuery(event);
  } else {
    const input = getInput(event);

    if (input === null) {
      return jsonResponse(400, { error: 'Body musi być poprawnym JSON-em.' });
    }

    runInput = getRunInputFromBody(input);
  }

  const { payload, error } = runInput;

  if (error) {
    return jsonResponse(400, { error });
  }

  try {
    const run = await runActor(token, payload);
    const finishedRun = await waitForFinish(token, run.id);

    if (!finishedRun.defaultDatasetId) {
      throw new Error('Apify nie zwróciło identyfikatora datasetu.');
    }

    const items = await getDatasetItems(token, finishedRun.defaultDatasetId);

    return jsonResponse(200, {
      runId: finishedRun.id,
      status: finishedRun.status,
      itemCount: Array.isArray(items) ? items.length : 0,
      items,
    });
  } catch (error) {
    return jsonResponse(502, {
      error: 'Błąd komunikacji z Apify.',
      details: error instanceof Error ? error.message : String(error),
    });
  }
};
