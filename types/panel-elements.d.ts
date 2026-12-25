// The elements panel.js looks up by id. tests/type-check.test.js compares the list with
// panel.html, so an id that is listed is on the page, as the element it is listed under.

declare namespace NetworkPlus {
  interface PanelElementIds {
    aside: 'details';
    button:
      | 'analysisCompareBtn'
      | 'analysisDomainsBtn'
      | 'clearBtn'
      | 'columnsBtn'
      | 'copySafeSupportSummaryBtn'
      | 'dataSafetyCancelBtn'
      | 'dataSafetyConfirmBtn'
      | 'dataSafetyCsvBtn'
      | 'dataSafetyFullBtn'
      | 'dataSafetySanitizedBtn'
      | 'detailsCloseBtn'
      | 'detailsCopyUrlBtn'
      | 'detailsSearchNext'
      | 'detailsSearchPrev'
      | 'exportHarBtn'
      | 'filterBtn'
      | 'importBtn'
      | 'inspector-request-toggle'
      | 'inspector-response-toggle'
      | 'overviewClearTime'
      | 'overviewPeakBtn'
      | 'overviewSlowestBtn'
      | 'overviewToggleBtn'
      | 'overviewZoomTime'
      | 'pauseBtn'
      | 'popoutBtn'
      | 'resendCurlFillBtn'
      | 'resendSendBtn'
      | 'responseBodyIssuesFilter'
      | 'retentionSaveBtn'
      | 'retryResponseBody'
      | 'sampleExitBtn'
      | 'sampleGuideBtn'
      | 'sampleGuideCloseBtn'
      | 'sampleGuideExitBtn'
      | 'sampleGuideRevealBtn'
      | 'searchAddBtn'
      | 'searchScopeBtn'
      | 'searchToggleBtn'
      | 'settingsBtn'
      | 'settingsCloseBtn'
      | 'shortcutBtn'
      | 'shortcutCloseBtn'
      | 'sseReloadBtn'
      | 'statusDetailsToggle'
      | 'supportBtn'
      | 'supportCloseBtn'
      | 'undockHintCloseBtn'
      | 'undoClearBtn'
      | 'webSocketOnlyBtn'
      | 'ws-message-next'
      | 'ws-message-prev'
      | 'ws-message-reset'
      | 'ws-message-search-toggle'
      | 'wsCaptureBtn'
      | 'wsCapturePromptBtn'
      | 'wsMessagesReloadBtn'
      | 'wsReloadBtn';
    dialog:
      | 'dataSafetyDialog'
      | 'resendDialog'
      | 'sampleGuideDialog'
      | 'settingsDialog'
      | 'shortcutDialog'
      | 'supportDialog'
      | 'undockHintDialog';
    div:
      | 'analysisChips'
      | 'analysisOutsideView'
      | 'comparePanel'
      | 'copyToast'
      | 'dataSafetyExportChoices'
      | 'dataSafetyWarning'
      | 'detailsSearchNav'
      | 'detailsSummary'
      | 'detailsTimingOverview'
      | 'detailsTitle'
      | 'inspector-divider'
      | 'inspector-request'
      | 'inspector-response'
      | 'overviewLatency'
      | 'overviewRangeControls'
      | 'overviewTimeBounds'
      | 'overviewTimeline'
      | 'overviewWaterfall'
      | 'req-body'
      | 'req-cookies'
      | 'req-headers'
      | 'req-query'
      | 'req-raw'
      | 'req-tab-bar'
      | 'res-body'
      | 'res-cookies'
      | 'res-headers'
      | 'res-raw'
      | 'res-tab-bar'
      | 'res-timing'
      | 'resizer'
      | 'responseBodyIssue'
      | 'sampleGuideEvidence'
      | 'searchPanel'
      | 'searchRows'
      | 'sseReloadActions'
      | 'ws-detail-tabs'
      | 'ws-details-panel'
      | 'ws-message-empty'
      | 'ws-message-find-row'
      | 'ws-timeline-header'
      | 'ws-timeline-scroll'
      | 'wsCapturePrompt';
    fieldset: 'dataSafetyScope';
    h2: 'dataSafetyDialogTitle' | 'supportDialogTitle';
    input:
      | 'dataSafetyScopeDisplayed'
      | 'dataSafetyScopeSelected'
      | 'importFile'
      | 'resendCredentials'
      | 'resendMethod'
      | 'resendUrl'
      | 'retentionLimit'
      | 'retentionUnlimited'
      | 'searchMatchesOnlyToggle'
      | 'sseCaptureToggle'
      | 'undockHintDontShowAgain'
      | 'ws-message-query';
    label: 'sseCaptureOption';
    main: 'content';
    p:
      | 'dataSafetyDialogDetail'
      | 'inspectorEmptyState'
      | 'overviewBinReadout'
      | 'overviewInstructions'
      | 'overviewLatencyEmpty'
      | 'overviewLatencyOmissions'
      | 'overviewNoDisplayed'
      | 'overviewTimeEmpty'
      | 'overviewTimeOmissions'
      | 'overviewTimeReadout'
      | 'resendError'
      | 'responseBodyIssueReason'
      | 'retentionError'
      | 'sampleGuideExitHelp'
      | 'shortcutSupportSummaryStatus'
      | 'sseCaptureHelp'
      | 'ws-messages-status';
    section: 'analysisBar' | 'sseCaptureSettings' | 'tableWrap' | 'trafficOverview' | 'ws-messages-panel';
    select: 'densitySelect' | 'langSelect' | 'themeSelect';
    span:
      | 'counter'
      | 'dataSafetyScopeDisplayedCount'
      | 'dataSafetyScopeSelectedCount'
      | 'dataSafetyStatus'
      | 'detailsSearchCount'
      | 'detailsSearchStatus'
      | 'offlineViewStatus'
      | 'overviewLatencyCount'
      | 'overviewRequestCount'
      | 'requestCountStatus'
      | 'retentionAnnouncement'
      | 'retentionStatus'
      | 'sampleCaptureStatus'
      | 'searchCount'
      | 'searchCountStatus'
      | 'searchPanelNotice'
      | 'selectedSize'
      | 'statsSummary'
      | 'statusDetails'
      | 'statusText'
      | 'totalSize'
      | 'ws-message-results';
    table: 'grid';
    tbody: 'tbody';
    textarea: 'resendBody' | 'resendCurlInput' | 'resendHeaders';
    thead: 'thead';
    ul: 'overviewRequests';
  }

  type PanelElements = {
    [Tag in keyof PanelElementIds as PanelElementIds[Tag]]: HTMLElementTagNameMap[Tag];
  };

  /** The panel's $: an element of the page by its id, or whatever another selector finds. */
  interface ElementQuery {
    <Id extends keyof PanelElements>(selector: `#${Id}`, root?: ParentNode | null): PanelElements[Id];
    (selector: string, root?: ParentNode | null): HTMLElement | null;
  }
}
