// What the scripts find where they run: the extension API as far as Network+ uses it,
// the vendored decompressor, and a few globals the standard library does not declare
// or types too loosely. The scripts are classic scripts with no imports, so every
// declaration here is global.
//
// API members are declared as an extension page has them. The web build gives the
// panel an empty `chrome` object and browsers differ, so code keeps testing for a
// member before it uses one.

declare const chrome: NetworkPlus.ExtensionApi;

// Present only when Node loads a script for its tests.
declare const module: NetworkPlus.NodeModule | undefined;

declare namespace NetworkPlus {
  interface NodeModule {
    exports: unknown;
    require(id: './payload-search.js'): PayloadSearchApi;
  }

  interface ExtensionEvent<Listener> {
    addListener(listener: Listener): void;
    removeListener(listener: Listener): void;
  }

  interface ExtensionApi {
    readonly devtools: DevToolsApi;
    readonly i18n: { getUILanguage(): string };
    readonly permissions: { request(permissions: PermissionRequest): Promise<boolean> };
    readonly runtime: RuntimeApi;
    readonly storage: StorageApi;
    readonly tabs: { create(properties: { url: string }): Promise<unknown> };
    readonly windows: WindowsApi;
  }

  interface PermissionRequest {
    permissions?: string[];
    origins?: string[];
  }

  interface RuntimeApi {
    readonly id: string;
    /** Set only while a callback runs. */
    readonly lastError?: { readonly message?: string };
    readonly onMessage: ExtensionEvent<
      (message: RuntimeMessage, sender: unknown, sendResponse: (response: unknown) => void) => true | undefined
    >;
    getManifest(): { readonly version?: unknown };
    getURL(path: string): string;
  }

  /** A message from another extension page: nothing about it has been checked. */
  type RuntimeMessage = { readonly type?: unknown } | null | undefined;

  interface StorageApi {
    readonly local: {
      get(keys: string[], callback: (items: Record<string, unknown>) => void): void;
      set(items: Record<string, unknown>, callback?: () => void): void;
    };
    readonly onChanged: ExtensionEvent<(changes: Record<string, StorageChange>, areaName: string) => void>;
  }

  interface StorageChange {
    readonly oldValue?: unknown;
    readonly newValue?: unknown;
  }

  interface WindowsApi {
    getAll(options: { windowTypes: string[] }, callback: (windows?: BrowserWindow[]) => void): void;
    update(windowId: number, changes: { state: 'minimized' }, callback: () => void): void;
  }

  interface BrowserWindow {
    readonly id: number;
    readonly focused: boolean;
  }

  /** chrome.scripting, as far as a resend uses it. */
  interface ScriptingApi {
    executeScript<Args extends unknown[], Result>(injection: {
      target: { tabId: number; frameIds?: number[]; documentIds?: string[] };
      world: 'ISOLATED';
      injectImmediately: boolean;
      /** Runs in the page from its source text, so it cannot use anything around it. */
      func: (...args: Args) => Result;
      args: Args;
    }): Promise<InjectionResult<Awaited<Result>>[]>;
  }

  /** What a function returned from the page of one frame. */
  interface InjectionResult<Result> {
    readonly documentId?: unknown;
    readonly result?: Untrusted<Result>;
  }

  interface DevToolsApi {
    readonly panels: {
      create(title: string, iconPath: string, pagePath: string, callback: (panel: unknown) => void): void;
      openResource(url: string, lineNumber: number, callback: () => void): void;
    };
  }

  /** The part of navigator.userAgentData the panel and the launcher read. */
  interface UserAgentData {
    readonly brands?: Untrusted<{ brand: string; version: string }[]>;
    readonly platform?: unknown;
  }

  /** vendor/fflate.js: the synchronous reader the web build uses. */
  interface Fflate {
    unzipSync(archive: Uint8Array, options: { filter(file: FflateFileInfo): boolean }): Record<string, Uint8Array<ArrayBuffer>>;
  }

  interface FflateFileInfo {
    readonly name: string;
    readonly size: number;
    readonly originalSize: number;
  }

  /**
   * A number that Number.isFinite, isInteger or isSafeInteger accepted. It is a type
   * of its own so that the false branch keeps NaN and Infinity possible.
   */
  type CheckedNumber = number & { readonly [checkedNumber]: true };
  const checkedNumber: unique symbol;

  /**
   * A value that Boolean accepted. It is a type of its own for the same reason: the
   * false branch keeps the empty string and 0 possible.
   */
  type Truthy<Value> = Exclude<Value, null | undefined | false | 0 | ''> & { readonly [truthy]: true };
  const truthy: unique symbol;
}

interface Window {
  chrome?: Partial<NetworkPlus.ExtensionApi>;
  /** Set by vendor/fflate.js, which only panel.html loads. */
  readonly fflate: NetworkPlus.Fflate;
  /** Set by web/trace-import.js on the web build. */
  readonly NetworkPlusTrace: NetworkPlus.TraceImportApi;
  /** Set by web/sample-capture.js on the web build: a made-up capture a visitor can open without a file. */
  NetworkPlusSample?: { readonly fileName: string; readonly har: unknown };
}

interface Navigator {
  readonly userAgentData?: NetworkPlus.UserAgentData;
}

interface Event {
  /** Marks the change event web/web-app.js sends itself, so it is not handled twice. */
  networkPlusWebHandled?: true;
}

// The standard library returns `any` from these, which switches checking off for
// everything read from the result. Overloads declared here are tried first. The
// default type arguments matter: without them a script would get `any` again.

interface JSON {
  parse(text: string): unknown;
}

interface ArrayConstructor {
  isArray(value: unknown): value is unknown[];
}

interface ObjectConstructor {
  entries<Value = unknown>(source: { [key: string]: Value } | ArrayLike<Value>): [string, Value][];
  entries(source: object): [string, unknown][];
  values<Value = unknown>(source: { [key: string]: Value } | ArrayLike<Value>): Value[];
  values(source: object): unknown[];
}

// The standard library accepts any value here but does not narrow it.

interface BooleanConstructor {
  <Value>(value: Value): value is NetworkPlus.Truthy<Value>;
}

// Asking whether a list of strings holds a value is how code checks what it was given,
// so the value may be anything. Lists of other things keep the library's stricter rule.

interface Array<T> {
  includes(value: T extends string ? unknown : never, fromIndex?: number): boolean;
  every(predicate: BooleanConstructor): this is NetworkPlus.Truthy<T>[];
}

interface ReadonlyArray<T> {
  includes(value: T extends string ? unknown : never, fromIndex?: number): boolean;
}

interface Set<T> {
  has(value: T extends string ? unknown : never): boolean;
}

interface NumberConstructor {
  isFinite(value: number): boolean;
  isFinite(value: unknown): value is NetworkPlus.CheckedNumber;
  isInteger(value: number): boolean;
  isInteger(value: unknown): value is NetworkPlus.CheckedNumber;
  isSafeInteger(value: number): boolean;
  isSafeInteger(value: unknown): value is NetworkPlus.CheckedNumber;
}
