import { ZodError, type ZodType } from 'zod';
import type { Config } from '../config.js';
import type {
  AddressSearcherOptions,
  BankBranchSearcherOptions,
  BankSearcherOptions,
  BusinessDayCheckResponse,
  HolidaysOptions,
  HolidaysResponse,
  NTACorporateInfoSearcherOptions,
  SchoolResolverResponse,
  SchoolSearcherOptions,
  SchoolSearcherResponse,
  WhoamiResponse,
} from './interfaces.compatible.js';
import {
  businessDayCheckResponseSchema,
  holidaysResponseSchema,
  schoolResolverResponseSchema,
  schoolSearcherResponseSchema,
  whoamiResponseSchema,
} from './schemas.compatible.js';
import type {
  APIVersion,
  BankSearchAPIVersion,
  AddressResolverResponseForVersion,
  AddressSearcherResponseForVersion,
  CityResolverResponseForVersion,
  NTACorporateInfoResolverResponseForVersion,
  NTACorporateInfoSearcherResponseForVersion,
  NTAQualifiedInvoiceIssuerInfoResolverResponseForVersion,
  BanksResponseForVersion,
  BankResolverResponseForVersion,
  BankBranchesResponseForVersion,
  BankBranchResolverResponseForVersion,
} from './validators.js';
import {
  CodeSet,
  type CodeSetOptions,
  type PostalCodeSetOptions,
} from './codeset.js';
import { buildAugmentedFetch } from './fetch_shim.js';
import { getValidators } from './validators.js';
export type { APIVersion, BankSearchAPIVersion } from './validators.js';

const DEFAULT_APIBASE_V1 = 'https://api.kenall.jp/v1';

/** How many times a code set is asked for while the server is building it. */
const CODE_SET_ATTEMPTS = 3;
/** The longest wait between them, in seconds, whatever `Retry-After` says. */
const CODE_SET_MAX_RETRY_AFTER = 30;

function normalizePostalCode(postalCode: string): string {
  const match = postalCode.match(/^(\d{3})-(\d{4})$/);
  if (match) {
    return match[1] + match[2];
  }
  return postalCode;
}

export class KENALLV1 {
  private readonly fetch: ReturnType<typeof buildAugmentedFetch>;
  readonly apibase: string;
  readonly timeout: number;

  /**
   * The constructor.
   *
   * @param apikey The key string that you want to call the API with. The key is
   *               shown in the dashboard you will be navigated to right after
   *               signing in to the service.
   * @param config Specifies the configuration given by {@link Config}.
   */
  constructor(
    readonly apikey: string,
    config: Config = {}
  ) {
    this.apibase = config.apibase || DEFAULT_APIBASE_V1;
    this.timeout = config.timeout || 10000;
    this.fetch = buildAugmentedFetch({
      baseURL: this.apibase,
      timeout: this.timeout,
      headers: { Authorization: `Token ${this.apikey}` },
      throwErrorsForNon2xx: true,
    });
  }

  protected async request(
    endpoint: string,
    params = {},
    apiVersion?: string
  ): Promise<unknown> {
    const r = await this.fetch(endpoint, {
      method: 'GET',
      params: params,
      headers: { ...(apiVersion ? { 'KenAll-API-Version': apiVersion } : {}) },
    });
    return await r.json();
  }

  /**
   * Validates the response payload against the given schema, converting a
   * {@link ZodError} into a plain {@link Error} for a consistent error surface.
   */
  private validate<T>(schema: ZodType<T>, payload: unknown): T {
    try {
      return schema.parse(payload);
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getAddress" API (endpoint: `/postalcode/{postalcode}`).
   *
   * @param postalCode The postal code to query with.
   * @param version The version of the database that the query has to be
   *                performed against. Will default to the latest available
   *                version if not specified.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns An {@link AddressResolverResponse}.
   */
  async getAddress<T extends APIVersion | undefined = undefined>(
    postalCode: string,
    version?: string | undefined,
    apiVersion?: T
  ): Promise<AddressResolverResponseForVersion<T>> {
    const resp = await this.request(
      `./postalcode/${encodeURIComponent(normalizePostalCode(postalCode))}`,
      version !== undefined ? { version: version } : {},
      apiVersion
    );
    try {
      return getValidators(apiVersion).validateAddressResolverResponse(
        resp
      ) as AddressResolverResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getCities" API (endpoint: `/cities/{prefectureCode}`).
   *
   * @param prefectureCode The prefecture code to query with.
   * @param version The version of the database that the query has to be
   *                performed against. Will default to the latest available
   *                version if not specified.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns A {@link CityResolverResponse}.
   */
  async getCities<T extends APIVersion | undefined = undefined>(
    prefectureCode: string,
    version?: string | undefined,
    apiVersion?: T
  ): Promise<CityResolverResponseForVersion<T>> {
    const resp = await this.request(
      `./cities/${encodeURIComponent(prefectureCode)}`,
      version !== undefined ? { version: version } : {},
      apiVersion
    );
    try {
      return getValidators(apiVersion).validateCityResolverResponse(
        resp
      ) as CityResolverResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "searchAddresses" API (endpoint: `/postalcode/?...`).
   *
   * @param options The query.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns An {@link AddressSearcherResponse}.
   */
  async searchAddresses<T extends APIVersion | undefined = undefined>(
    options: AddressSearcherOptions,
    apiVersion?: T
  ): Promise<AddressSearcherResponseForVersion<T>> {
    const params: { [k: string]: string } = {};
    if (options.q !== undefined) {
      params.q = options.q;
    }
    if (options.t !== undefined) {
      params.t = options.t;
    }
    if (options.offset !== undefined) {
      params.offset = String(options.offset | 0);
    }
    if (options.limit !== undefined) {
      params.limit = String(options.limit | 0);
    }
    if (options.version !== undefined) {
      params.version = options.version;
    }
    if (options.facet !== undefined) {
      params.facet = options.facet;
    }
    const resp = await this.request('./postalcode/', params, apiVersion);
    try {
      return getValidators(apiVersion).validateAddressSearcherResponse(
        resp
      ) as AddressSearcherResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getNTACorporateInfo" API (endpoint: `/houjinbangou/{corporateNumber}`).
   *
   * @param corporateNumber The corporate number to query with.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns An {@link NTACorporateInfoResolverResponse}.
   */
  async getNTACorporateInfo<T extends APIVersion | undefined = undefined>(
    corporateNumber: string,
    apiVersion?: T
  ): Promise<NTACorporateInfoResolverResponseForVersion<T>> {
    try {
      const resp = await this.request(
        `./houjinbangou/${encodeURIComponent(corporateNumber)}`,
        {},
        apiVersion
      );
      return getValidators(apiVersion).validateNTACorporateInfoResolverResponse(
        resp
      ) as NTACorporateInfoResolverResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "searchNTACorporateInfo" API (endpoint: `/houjinbangou?...`).
   *
   * @param options The query.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns An {@link NTACorporateInfoSearcherResponse}.
   */
  async searchNTACorporateInfo<T extends APIVersion | undefined = undefined>(
    options: NTACorporateInfoSearcherOptions,
    apiVersion?: T
  ): Promise<NTACorporateInfoSearcherResponseForVersion<T>> {
    const params: { [k: string]: string } = {};
    if (options.query !== undefined) {
      params.q = options.query;
    }
    if (options.mode !== undefined) {
      params.mode = options.mode;
    }
    if (options.offset !== undefined) {
      params.offset = String(options.offset | 0);
    }
    if (options.limit !== undefined) {
      params.limit = String(options.limit | 0);
    }
    if (options.facet_area !== undefined) {
      params.facet_area = options.facet_area;
    }
    if (options.facet_kind !== undefined) {
      params.facet_kind = options.facet_kind;
    }
    if (options.facet_process !== undefined) {
      params.facet_process = options.facet_process;
    }
    if (options.facet_close_cause !== undefined) {
      params.facet_close_cause = options.facet_close_cause;
    }
    try {
      const resp = await this.request('./houjinbangou', params, apiVersion);
      return getValidators(apiVersion).validateNTACorporateInfoSearcherResponse(
        resp
      ) as NTACorporateInfoSearcherResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getNTAQualifiedInvoiceIssuerInfo" API (endpoint: `/invoice/{issuerNumber}`).
   *
   * @param issuerNumber The qualified invoice issuer number to query with.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns An {@link NTAQualifiedInvoiceIssuerInfoResolverResponse}.
   */
  async getNTAQualifiedInvoiceIssuerInfo<
    T extends APIVersion | undefined = undefined,
  >(
    issuerNumber: string,
    apiVersion?: T
  ): Promise<NTAQualifiedInvoiceIssuerInfoResolverResponseForVersion<T>> {
    try {
      const resp = await this.request(
        `./invoice/${encodeURIComponent(issuerNumber)}`,
        {},
        apiVersion
      );
      return getValidators(
        apiVersion
      ).validateNTAQualifiedInvoiceIssuerInfoResolverResponse(
        resp
      ) as NTAQualifiedInvoiceIssuerInfoResolverResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getBanks" API (endpoint: `/bank`).
   *
   * @param apiVersion The API version. The return type is determined based
   *                  on this argument, and thus it cannot be a variable.
   * @returns A {@link BanksResponse}.
   */
  async getBanks<T extends APIVersion | undefined = undefined>(
    apiVersion?: T
  ): Promise<BanksResponseForVersion<T>> {
    try {
      const resp = await this.request('./bank', {}, apiVersion);
      return getValidators(apiVersion).validateBanksResponse(
        resp
      ) as BanksResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getBanks" API with a set of search parameters
   * (endpoint: `/bank?...`).
   *
   * Unlike {@link getBanks}, an empty result is not an error here: as long as
   * `q` or `type` is given, the API responds with a 200 and an empty `data`
   * instead of a 404.
   *
   * The search parameters were introduced in the 2026-08-01 API version;
   * earlier versions ignore them and return the whole set, which is why
   * `apiVersion` cannot be an older one.
   *
   * @param options The query.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns A {@link BanksResponse}.
   */
  async searchBanks<T extends BankSearchAPIVersion | undefined = undefined>(
    options: BankSearcherOptions = {},
    apiVersion?: T
  ): Promise<BanksResponseForVersion<T>> {
    const params: { [k: string]: string } = {};
    if (options.q !== undefined) {
      params.q = options.q;
    }
    if (options.match !== undefined) {
      params.match = options.match;
    }
    if (options.type !== undefined) {
      params.type = options.type;
    }
    if (options.version !== undefined) {
      params.version = options.version;
    }
    try {
      const resp = await this.request('./bank', params, apiVersion);
      return getValidators(apiVersion).validateBanksResponse(
        resp
      ) as BanksResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getBank" API (endpoint: `/bank/{bankCode}`).
   *
   * @param bankCode The bank code to query with.
   * @param apiVersion The API version. The return type is determined based
   *                 on this argument, and thus it cannot be a variable.
   * @returns A {@link BankResolverResponse}.
   */
  async getBank<T extends APIVersion | undefined = undefined>(
    bankCode: string,
    apiVersion?: T
  ): Promise<BankResolverResponseForVersion<T>> {
    try {
      const resp = await this.request(
        `./bank/${encodeURIComponent(bankCode)}`,
        {},
        apiVersion
      );
      return getValidators(apiVersion).validateBankResolverResponse(
        resp
      ) as BankResolverResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getBankBranch" API (endpoint: `/bank/{bankCode}/branches`).
   *
   * @param bankCode The bank code to query with.
   * @param apiVersion The API version. The return type is determined based
   *                on this argument, and thus it cannot be a variable.
   * @returns A {@link BankBranchesResponse}.
   */
  async getBankBranches<T extends APIVersion | undefined = undefined>(
    bankCode: string,
    apiVersion?: T
  ): Promise<BankBranchesResponseForVersion<T>> {
    try {
      const resp = await this.request(
        `./bank/${encodeURIComponent(bankCode)}/branches`,
        {},
        apiVersion
      );
      return getValidators(apiVersion).validateBankBranchesResponse(
        resp
      ) as BankBranchesResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getBankBranches" API with a set of search parameters
   * (endpoint: `/bank/{bankCode}/branches?...`).
   *
   * Unlike {@link getBankBranches}, an empty result is not an error here: as
   * long as `q` is given and the bank itself exists, the API responds with a
   * 200 and an empty `branches` instead of a 404.
   *
   * The search parameters were introduced in the 2026-08-01 API version;
   * earlier versions ignore them and return every branch, which is why
   * `apiVersion` cannot be an older one.
   *
   * @param bankCode The bank code to query with.
   * @param options The query.
   * @param apiVersion The API version. The return type is determined based
   *                   on this argument, and thus it cannot be a variable.
   * @returns A {@link BankBranchesResponse}.
   */
  async searchBankBranches<
    T extends BankSearchAPIVersion | undefined = undefined,
  >(
    bankCode: string,
    options: BankBranchSearcherOptions = {},
    apiVersion?: T
  ): Promise<BankBranchesResponseForVersion<T>> {
    const params: { [k: string]: string } = {};
    if (options.q !== undefined) {
      params.q = options.q;
    }
    if (options.match !== undefined) {
      params.match = options.match;
    }
    if (options.version !== undefined) {
      params.version = options.version;
    }
    try {
      const resp = await this.request(
        `./bank/${encodeURIComponent(bankCode)}/branches`,
        params,
        apiVersion
      );
      return getValidators(apiVersion).validateBankBranchesResponse(
        resp
      ) as BankBranchesResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "getBankBranch" API (endpoint: `/bank/{bankCode}/branches/{branchCode}`).
   *
   * @param bankCode The bank code to query with.
   * @param branchCode The branch code to query with.
   * @param apiVersion The API version. The return type is determined based
   *               on this argument, and thus it cannot be a variable.
   * @returns A {@link BankBranchResolverResponse}.
   */
  async getBankBranch<T extends APIVersion | undefined = undefined>(
    bankCode: string,
    branchCode: string,
    apiVersion?: T
  ): Promise<BankBranchResolverResponseForVersion<T>> {
    try {
      const resp = await this.request(
        `./bank/${encodeURIComponent(bankCode)}/branches/${encodeURIComponent(branchCode)}`,
        {},
        apiVersion
      );
      return getValidators(apiVersion).validateBankBranchResolverResponse(
        resp
      ) as BankBranchResolverResponseForVersion<T>;
    } catch (e) {
      if (e instanceof ZodError) {
        throw new Error(
          `invalid response payload: ${e.issues.map((i) => `${i.path}: ${i.message}`).join(', ')}`
        );
      }
      throw e;
    }
  }

  /**
   * Invokes "whoami" API (endpoint: `/whoami`).
   *
   * This API is not versioned.
   *
   * @returns A {@link WhoamiResponse} that contains the IP address the request
   *          was made from.
   */
  async whoami(): Promise<WhoamiResponse> {
    const resp = await this.request('./whoami');
    return this.validate(whoamiResponseSchema, resp);
  }

  /**
   * Invokes "getHolidays" API (endpoint: `/holidays`).
   *
   * This API is not versioned.
   *
   * @param options The query. When `year` is given, `from` and `to` are
   *                ignored and the whole year is returned.
   * @returns A {@link HolidaysResponse}.
   */
  async getHolidays(options: HolidaysOptions = {}): Promise<HolidaysResponse> {
    const params: { [k: string]: string } = {};
    if (options.year !== undefined) {
      params.year = String(options.year);
    }
    if (options.from !== undefined) {
      params.from = options.from;
    }
    if (options.to !== undefined) {
      params.to = options.to;
    }
    const resp = await this.request('./holidays', params);
    return this.validate(holidaysResponseSchema, resp);
  }

  /**
   * Invokes "checkBusinessDay" API (endpoint: `/businessdays/check`).
   *
   * This API is not versioned.
   *
   * @param date The date to check, in the form of `"YYYY-MM-DD"`.
   * @returns A {@link BusinessDayCheckResponse}.
   */
  async checkBusinessDay(date: string): Promise<BusinessDayCheckResponse> {
    const resp = await this.request('./businessdays/check', { date: date });
    return this.validate(businessDayCheckResponseSchema, resp);
  }

  /**
   * Invokes "getSchool" API (endpoint: `/school/{schoolCode}`).
   *
   * This API is not versioned.
   *
   * @param schoolCode The 13 digit school code to query with.
   * @returns A {@link SchoolResolverResponse}.
   */
  async getSchool(schoolCode: string): Promise<SchoolResolverResponse> {
    const resp = await this.request(
      `./school/${encodeURIComponent(schoolCode)}`
    );
    return this.validate(schoolResolverResponseSchema, resp);
  }

  /**
   * Invokes "searchSchool" API (endpoint: `/school/?...`).
   *
   * This API is not versioned.
   *
   * @param options The query.
   * @returns A {@link SchoolSearcherResponse}.
   */
  async searchSchool(
    options: SchoolSearcherOptions
  ): Promise<SchoolSearcherResponse> {
    const params: { [k: string]: string } = { q: options.q };
    if (options.offset !== undefined) {
      params.offset = String(options.offset | 0);
    }
    if (options.limit !== undefined) {
      params.limit = String(options.limit | 0);
    }
    if (options.facet_area !== undefined) {
      params.facet_area = options.facet_area;
    }
    if (options.facet_prefecture !== undefined) {
      params.facet_prefecture = options.facet_prefecture;
    }
    if (options.facet_type !== undefined) {
      params.facet_type = options.facet_type;
    }
    if (options.facet_establishment_type !== undefined) {
      params.facet_establishment_type = options.facet_establishment_type;
    }
    if (options.facet_branch !== undefined) {
      params.facet_branch = options.facet_branch;
    }
    const resp = await this.request('./school/', params);
    return this.validate(schoolSearcherResponseSchema, resp);
  }

  /**
   * Fetches the postal codes of a version as a {@link CodeSet}
   * (endpoint: `/postalcode/set/`), to check postal codes offline.
   *
   * This API is not versioned.
   *
   * @param options Which codes, of which version.
   * @returns A {@link CodeSet} of 7-digit postal codes.
   */
  async getPostalCodeSet(options: PostalCodeSetOptions = {}): Promise<CodeSet> {
    const params: { [k: string]: string } = {};
    if (options.kind !== undefined) {
      params.kind = options.kind;
    }
    return this.requestCodeSet('./postalcode/set/', params, options);
  }

  /**
   * Fetches the cities' JIS X 0402 codes of a version as a {@link CodeSet}
   * (endpoint: `/cities/set/`).
   *
   * This API is not versioned.
   *
   * @param options Which version.
   * @returns A {@link CodeSet} of 5-digit codes, without their check digits.
   */
  async getCitySet(options: CodeSetOptions = {}): Promise<CodeSet> {
    return this.requestCodeSet('./cities/set/', {}, options);
  }

  /**
   * Fetches the corporate numbers of a version as a {@link CodeSet}
   * (endpoint: `/houjinbangou/set/`). The numbers of closed corporations are
   * not in it.
   *
   * This API is not versioned.
   *
   * @param options Which version.
   * @returns A {@link CodeSet} of 12-digit numbers: the corporate numbers
   *          without their check digits, the leading one.
   */
  async getNTACorporateNumberSet(
    options: CodeSetOptions = {}
  ): Promise<CodeSet> {
    return this.requestCodeSet('./houjinbangou/set/', {}, options);
  }

  /**
   * Fetches the qualified invoice issuer numbers of a version as a
   * {@link CodeSet} (endpoint: `/invoice/set/`). Every number ever registered
   * is in it, those revoked or expired too.
   *
   * This API is not versioned.
   *
   * @param options Which version.
   * @returns A {@link CodeSet} of 12-digit numbers: the issuer numbers
   *          without the T and their check digits.
   */
  async getNTAQualifiedInvoiceIssuerNumberSet(
    options: CodeSetOptions = {}
  ): Promise<CodeSet> {
    return this.requestCodeSet('./invoice/set/', {}, options);
  }

  /**
   * A code set, revalidating `previous`, and asked for again while the server
   * says it is building it (503).
   */
  private async requestCodeSet(
    endpoint: string,
    params: { [k: string]: string },
    { version, previous }: CodeSetOptions
  ): Promise<CodeSet> {
    if (version !== undefined) {
      params.version = version;
    }
    const etag = previous?.etag;
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await this.fetch(endpoint, {
          method: 'GET',
          params: params,
          headers: { ...(etag !== undefined ? { 'If-None-Match': etag } : {}) },
        });
        return new CodeSet(
          new Uint8Array(await r.arrayBuffer()),
          r.headers.get('ETag') ?? undefined
        );
      } catch (e) {
        const response = (e as { response?: Response }).response;
        if (response?.status === 304 && previous !== undefined) {
          return previous;
        }
        if (response?.status === 503 && attempt < CODE_SET_ATTEMPTS) {
          await sleep(retryAfter(response) * 1000);
          continue;
        }
        throw e;
      }
    }
  }
}

/** How long `response` asks to wait, in seconds: 5 unless it says. */
function retryAfter(response: Response): number {
  const seconds = Number(response.headers.get('Retry-After') ?? Number.NaN);
  return Number.isInteger(seconds) && seconds >= 0
    ? Math.min(seconds, CODE_SET_MAX_RETRY_AFTER)
    : 5;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
