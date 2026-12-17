// Dev test data (bundled by Parcel; used only when FileMaker is not present)
const DEV_CLIENT_DATA = require('../client.json');
const DEV_USERS_DATA = require('../users.json');

// Global state
let currentChild = null;
let currentAccount = null;
let children = [];
let sessionNotes = [];
let currentReminders = [];
let currentGoals = [];
let currentFamilyMembers = [];
let currentClientUsers = [];
let currentUserList = [];
let allAccounts = [];
// Who is looking at the Accounts page, sent by Manage: UserAccount getAll (10/2/26).
// null until FileMaker says otherwise - treated as admin so an older script
// still gets the full page. The script enforces the real rules either way.
let accountsMe = null;
// Every CF/COTA Supervisor, for the supervisor dropdowns. Non-admins no longer
// get the full account list, so allAccounts can't be used for this.
let accountSupervisors = [];
let previousPage = null;
// Record-level back navigation
let previousAccount = null;       // last account viewed before current one
let previousChildData = null;     // raw data of last client viewed before current one
let lastRenderedChildRawData = null; // raw data from most recent renderInterface call
let suppressHistoryOnce = false;  // prevents switchPage from recording history on restore
let isOfflineMode = false;        // set by loadClientList; the Sync button only shows offline
// When true, the next renderInterface call will not populate address fields.
let suppressRenderAfterNewClient = false;
// When true, we recently requested a New Client and should ignore
// FileMaker's immediate "new client" response that may contain
// stale address values.
let isCreatingNewClient = false;

// crypto.randomUUID() requires a secure context and is unavailable in FileMaker's WebView on Windows
function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

function splitNameParts(fullName) {
  const trimmed = (fullName || '').trim();
  if (!trimmed) return { firstName: '', lastName: '' };
  const parts = trimmed.split(/\s+/);
  const firstName = parts.shift() || '';
  return { firstName, lastName: parts.join(' ') };
}

function getServiceCoordinatorValues() {
  const firstName = document.getElementById('serviceCoordinatorFirstName').value.trim();
  const lastName = document.getElementById('serviceCoordinatorLastName').value.trim();
  return {
    firstName,
    lastName,
    fullName: [firstName, lastName].filter(Boolean).join(' ').trim()
  };
}

function setServiceCoordinatorValues(firstName, lastName, fallbackFullName = '') {
  let safeFirstName = (firstName || '').trim();
  let safeLastName = (lastName || '').trim();
  if (!safeFirstName && !safeLastName && fallbackFullName) {
    const parsed = splitNameParts(fallbackFullName);
    safeFirstName = parsed.firstName;
    safeLastName = parsed.lastName;
  }
  document.getElementById('serviceCoordinatorFirstName').value = safeFirstName;
  document.getElementById('serviceCoordinatorLastName').value = safeLastName;
}

function getStoredServiceCoordinatorValues(child) {
  const combined = (child?.serviceCoordinator || '').trim();
  let firstName = (child?.serviceCoordinatorFirstName || '').trim();
  let lastName = (child?.serviceCoordinatorLastName || '').trim();
  if (!firstName && !lastName && combined) {
    const parsed = splitNameParts(combined);
    firstName = parsed.firstName;
    lastName = parsed.lastName;
  }
  return {
    firstName,
    lastName,
    fullName: [firstName, lastName].filter(Boolean).join(' ').trim() || combined
  };
}

// Values rendered into innerHTML below come from FileMaker fields.
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDisplayDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  // Keep already-formatted dates unchanged.
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) {
    return raw;
  }

  // Handle ISO date and ISO datetime without timezone shifting.
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    return `${month}/${day}/${year}`;
  }

  // Fall back to Date parsing for uncommon formats.
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    const year = parsed.getFullYear();
    return `${month}/${day}/${year}`;
  }

  // If it cannot be parsed, return the original value.
  return raw;
}

// Page switching
function switchPage(page, { skipReload = false } = {}) {
  const clientsPage = document.getElementById('clientsPage');
  const accountsPage = document.getElementById('accountsPage');
  const dashboardPage = document.getElementById('dashboardPage');
  const reinstatePage = document.getElementById('reinstatePage');

  // Hide loading screen on first navigation — this prevents the blank initial
  // clients page from being recorded as a history entry.
  const loadingScreen = document.getElementById('loadingScreen');
  const isFirstLoad = loadingScreen && loadingScreen.style.display !== 'none';
  if (isFirstLoad) {
    loadingScreen.style.display = 'none';
  } else if (suppressHistoryOnce) {
    suppressHistoryOnce = false; // consume the flag, skip recording
  } else {
    // Track history for back navigation.
    // Only record 'clients' as the active page when a record is actually open;
    // blank Client Management is not a meaningful destination to go back to.
    const mainContent = document.getElementById('mainContent');
    const clientRecordVisible = mainContent && mainContent.style.display !== 'none';
    const activePage = dashboardPage.style.display !== 'none' ? 'dashboard'
      : accountsPage.style.display !== 'none' ? 'accounts'
      : reinstatePage.style.display !== 'none' ? 'reinstate'
      : clientRecordVisible ? 'clients'
      : null; // blank clients page — not worth tracking
    if (activePage && activePage !== page) previousPage = activePage;
  }

  // Show/hide header back button.
  // On the clients page: show only when a record is open.
  // On other pages: show only when there is a real page to go back to.
  const backBtn = document.getElementById('backBtn');
  if (backBtn) {
    const mainContent = document.getElementById('mainContent');
    const clientRecordOpen = page === 'clients' && mainContent && mainContent.style.display !== 'none';
    const hasHistory = previousPage !== null;
    backBtn.style.display = (clientRecordOpen || (page !== 'clients' && hasHistory)) ? '' : 'none';
  }

  document.querySelectorAll('.hamburger-menu-item').forEach(item => {
    item.classList.toggle('active', item.dataset.page === page);
  });

  const headerTitle = document.getElementById('headerTitle');
  const headerSubtitle = document.querySelector('.header-subtitle');

  reinstatePage.style.display = page === 'reinstate' ? '' : 'none';

  if (page === 'dashboard') {
    dashboardPage.style.display = '';
    clientsPage.style.display = 'none';
    accountsPage.style.display = 'none';
    if (headerTitle) headerTitle.textContent = 'Client Dashboard';
    if (headerSubtitle) headerSubtitle.textContent = 'Recent session activity';
    document.getElementById('clearBtn').style.display = '';
    document.getElementById('clearBtn').textContent = 'New Client';
    document.getElementById('clearBtn').onclick = null;
    document.getElementById('clearBtn').addEventListener('click', handleClear);
    document.getElementById('saveBtn').onclick = handleSave;
    document.getElementById('cancelBtn').onclick = handleCancelClient;
  } else if (page === 'clients') {
    dashboardPage.style.display = 'none';
    clientsPage.style.display = '';
    accountsPage.style.display = 'none';
    if (headerTitle) headerTitle.textContent = 'Client Management';
    if (headerSubtitle) headerSubtitle.textContent = 'Manage clients and session notes';
    document.getElementById('clearBtn').style.display = '';
    document.getElementById('clearBtn').innerHTML = `<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3V13M3 8H13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> New Client`;
    document.getElementById('clearBtn').onclick = null;
    document.getElementById('clearBtn').addEventListener('click', handleClear);
    document.getElementById('saveBtn').onclick = handleSave;
    document.getElementById('cancelBtn').onclick = handleCancelClient;
  } else if (page === 'accounts') {
    dashboardPage.style.display = 'none';
    clientsPage.style.display = 'none';
    accountsPage.style.display = '';
    if (headerTitle) headerTitle.textContent = 'User Accounts';
    if (headerSubtitle) headerSubtitle.textContent = 'Manage user accounts and roles';
    document.getElementById('clearBtn').innerHTML = `<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 3V13M3 8H13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg> New User`;
    document.getElementById('clearBtn').onclick = null;
    document.getElementById('clearBtn').addEventListener('click', handleNewAccount);
    document.getElementById('saveBtn').onclick = handleAccountSave;
    document.getElementById('cancelBtn').onclick = handleCancelAccount;
    applyAccountPermissions();
    if (!skipReload) loadAccounts();
  } else if (page === 'reinstate') {
    dashboardPage.style.display = 'none';
    clientsPage.style.display = 'none';
    accountsPage.style.display = 'none';
    if (headerTitle) headerTitle.textContent = 'Reinstate Clients';
    if (headerSubtitle) headerSubtitle.textContent = 'Inactive and deleted clients';
    document.getElementById('clearBtn').style.display = 'none';
    if (!skipReload) loadReinstateList();
  }
  updateSyncButton();
  // The dashboard's client list is out of date after a reinstate; reload it on the way back.
  if (page === 'dashboard' && reinstateState.rosterStale && window.FileMaker) {
    reinstateState.rosterStale = false;
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'loadDashboard' }));
  }
}

// Sync button: offline only, and only on the main dashboard
function updateSyncButton() {
  const syncBtn = document.getElementById('syncBtn');
  const onDashboard = document.getElementById('dashboardPage').style.display !== 'none';
  if (syncBtn) syncBtn.style.display = isOfflineMode && onDashboard ? '' : 'none';
}

// Modal functions
function showModal(message) {
  const modal = document.getElementById('modal');
  const modalMessage = document.getElementById('modalMessage');
  modalMessage.textContent = message;
  modal.style.display = 'flex';
}

function hideModal() {
  const modal = document.getElementById('modal');
  modal.style.display = 'none';
}

// Initialize the interface
function initInterface() {
  // Get DOM elements
  const openSearchBtn = document.getElementById('openSearchBtn');
  const searchModal = document.getElementById('searchModal');
  const searchModalClose = document.querySelector('.search-modal-close');
  const searchFirstName = document.getElementById('searchFirstName');
  const searchLastName = document.getElementById('searchLastName');
  const searchBtn = document.getElementById('searchBtn');
  const searchResults = document.getElementById('searchResults');
  const firstName = document.getElementById('firstName');
  const lastName = document.getElementById('lastName');
  const saveBtn = document.getElementById('saveBtn');
  const clearBtn = document.getElementById('clearBtn');
  const sessionNotesList = document.getElementById('sessionNotesList');
  const modalClose = document.querySelector('.modal-close');
  const modalOkBtn = document.getElementById('modalOkBtn');

  // Export modal event listeners
  const exportBtn = document.getElementById('exportBtn');
  const exportModal = document.getElementById('exportModal');
  const exportModalClose = document.querySelector('.export-modal-close');
  const exportCancelBtn = document.getElementById('exportCancelBtn');
  const exportSubmitBtn = document.getElementById('exportSubmitBtn');

  const updateExportDateVisibility = () => {
    const exportTypeEl = document.querySelector('input[name="exportType"]:checked');
    const exportType = exportTypeEl ? exportTypeEl.value : 'sessionNotes';
    const dateGroup = document.querySelector('.export-date-group');
    if (dateGroup) {
      // Voided Notes Report filters on the date each note was voided.
      // Contractor Invoices (New Only) takes no dates (12/14/26 HS 128359).
      dateGroup.style.display = exportType === 'sessionNotes' || exportType === 'contractorInvoices' ? 'none' : 'grid';
    }
  };

  exportBtn.addEventListener('click', () => {
    if (!isAppAdmin()) return;
    exportModal.style.display = 'flex';
    updateExportDateVisibility();
  });

  document.querySelectorAll('input[name="exportType"]').forEach(radio => {
    radio.addEventListener('change', updateExportDateVisibility);
  });

  const closeExportModal = () => {
    exportModal.style.display = 'none';
  };

  exportModalClose.addEventListener('click', closeExportModal);
  exportCancelBtn.addEventListener('click', closeExportModal);
  exportModal.addEventListener('click', (e) => {
    if (e.target.id === 'exportModal') closeExportModal();
  });

  exportSubmitBtn.addEventListener('click', handleExport);

  // Sync button - triggers a FileMaker mirror sync when running offline
  const syncBtn = document.getElementById('syncBtn');
  syncBtn.addEventListener('click', () => {
    if (window.FileMaker) {
      // Save the open client first so its edits go with this sync. FileMaker runs queued scripts in order, so the save finishes first.
      const hasUnsavedClient = saveBtn.onclick === handleSave && document.getElementById('savebar').style.display !== 'none';
      if (hasUnsavedClient && !handleSave()) return;
      window.FileMaker.PerformScript('MirrorSync 6 (Session Notes)');
    }
  });

  // Search modal event listeners
  openSearchBtn.addEventListener('click', () => {
    searchModal.style.display = 'flex';
    searchFirstName.focus();
  });
  searchModalClose.addEventListener('click', () => {
    searchModal.style.display = 'none';
  });
  searchModal.addEventListener('click', (e) => {
    if (e.target.id === 'searchModal') {
      searchModal.style.display = 'none';
    }
  });

  // Modal event listeners
  modalClose.addEventListener('click', hideModal);
  modalOkBtn.addEventListener('click', hideModal);
  document.getElementById('modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal') hideModal();
  });

  // Event listeners
  searchBtn.addEventListener('click', handleSearch);
  searchFirstName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleSearch();
  });
  searchLastName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleSearch();
  });
  saveBtn.onclick = handleSave;
  document.getElementById('cancelBtn').onclick = handleCancelClient;
  clearBtn.addEventListener('click', handleClear);
  document.getElementById('deleteClientBtn').addEventListener('click', handleDeleteClient);
  document.getElementById('clientUsersList').addEventListener('click', (e) => {
    const noteBtn = e.target.closest('.cu-add-note-btn');
    if (noteBtn) {
      const idx = Number(noteBtn.dataset.cuIndex);
      if (currentClientUsers[idx] !== undefined) handleAddNote(currentClientUsers[idx]);
      return;
    }
    const statusBtn = e.target.closest('.cu-status-btn');
    if (statusBtn) {
      const idx = Number(statusBtn.dataset.cuIndex);
      if (currentClientUsers[idx] !== undefined) handleServiceStatus(currentClientUsers[idx], statusBtn.dataset.status);
      return;
    }
    const deleteBtn = e.target.closest('.cu-delete-btn');
    if (deleteBtn) {
      const idx = Number(deleteBtn.dataset.cuIndex);
      deleteClientUser(idx);
    }
  });
  document.getElementById('clientStatusBtn').addEventListener('click', handleClientStatus);
  document.getElementById('addServiceProviderBtn').addEventListener('click', addClientUser);

  // Track changes in form fields
  firstName.addEventListener('input', checkForChanges);
  lastName.addEventListener('input', checkForChanges);
  document.getElementById('clientId').addEventListener('input', checkForChanges);
  document.getElementById('county').addEventListener('input', checkForChanges);
  document.getElementById('serviceCoordinatorFirstName').addEventListener('input', checkForChanges);
  document.getElementById('serviceCoordinatorLastName').addEventListener('input', checkForChanges);
  document.getElementById('addReminderBtn').addEventListener('click', () => addReminder());
  document.getElementById('reminderInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addReminder();
  });
  document.getElementById('addGoalBtn').addEventListener('click', () => addGoal());
  document.getElementById('goalInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addGoal();
  });
  document.getElementById('interventionistNotes').addEventListener('input', checkForChanges);
  document.getElementById('myNotes').addEventListener('input', onMyNotesInput);
  document.getElementById('ifspStartDate').addEventListener('input', checkForChanges);
  document.getElementById('language').addEventListener('input', checkForChanges);
  document.getElementById('addrStreet').addEventListener('input', checkForChanges);
  document.getElementById('addrStreet2').addEventListener('input', checkForChanges);
  document.getElementById('addrCity').addEventListener('input', checkForChanges);
  document.getElementById('addrState').addEventListener('input', checkForChanges);
  document.getElementById('addrZip').addEventListener('input', checkForChanges);
  document.getElementById('addFamilyMemberBtn').addEventListener('click', addFamilyMember);
  document.getElementById('familyMembersList').addEventListener('input', (e) => {
    const inp = e.target.closest('[data-index]');
    if (!inp || inp.type === 'checkbox') return;
    const idx = Number(inp.dataset.index);
    const field = inp.dataset.field;
    if (currentFamilyMembers[idx] !== undefined) {
      currentFamilyMembers[idx][field] = inp.value;
      checkForChanges();
    }
  });
  document.getElementById('familyMembersList').addEventListener('change', (e) => {
    const inp = e.target.closest('[data-index]');
    if (!inp || inp.type !== 'checkbox') return;
    const idx = Number(inp.dataset.index);
    const field = inp.dataset.field;
    if (currentFamilyMembers[idx] !== undefined) {
      if (field === 'preferred') {
        setPreferred(idx, inp.checked);
        displayFamilyMembers();
      } else {
        currentFamilyMembers[idx][field] = inp.checked;
      }
      checkForChanges();
    }
  });
  document.getElementById('clientUsersList').addEventListener('input', handleClientUserChange);
  document.getElementById('clientUsersList').addEventListener('change', handleClientUserChange);

  console.log('EIS Kids Client initialized');

  // FileMaker WebViewer keyboard fix (iPad + external keyboard):
  // Keep a hidden input focused whenever no real input is active.
  // This prevents FileMaker from intercepting spacebar and arrow keys
  // at the native UIKit level before they reach this WebViewer.
  const focusSink = document.getElementById('fmKeyboardFocusSink');
  if (focusSink) {
    document.addEventListener('focusout', () => {
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body || active === focusSink) {
          focusSink.focus({ preventScroll: true });
        }
      });
    });
    focusSink.focus({ preventScroll: true });
  }

  // Hamburger menu
  const hamburgerBtn = document.getElementById('hamburgerBtn');
  const hamburgerMenu = document.getElementById('hamburgerMenu');

  hamburgerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = hamburgerMenu.classList.contains('open');
    hamburgerMenu.classList.toggle('open', !isOpen);
    hamburgerBtn.setAttribute('aria-expanded', String(!isOpen));
    hamburgerMenu.setAttribute('aria-hidden', String(isOpen));
  });

  document.addEventListener('click', () => {
    hamburgerMenu.classList.remove('open');
    hamburgerBtn.setAttribute('aria-expanded', 'false');
    hamburgerMenu.setAttribute('aria-hidden', 'true');
  });

  hamburgerMenu.addEventListener('click', (e) => e.stopPropagation());

  // Wire up hamburger menu items. Page items switch pages; the admin items
  // (Export, Child Not Present Report) have their own handlers and just close the menu.
  document.querySelectorAll('.hamburger-menu-item').forEach(item => {
    item.addEventListener('click', () => {
      if (item.dataset.page) switchPage(item.dataset.page);
      hamburgerMenu.classList.remove('open');
      hamburgerBtn.setAttribute('aria-expanded', 'false');
      hamburgerMenu.setAttribute('aria-hidden', 'true');
    });
  });

  // Child Not Present Report (10/29/26): admins only. Opens in its own FileMaker window.
  document.getElementById('childNotPresentReportBtn').addEventListener('click', () => {
    if (!isAppAdmin()) return;
    if (window.FileMaker) {
      window.FileMaker.PerformScript('Report: Child Not Present', '');
    } else {
      console.log('FileMaker not available - Report: Child Not Present');
    }
  });

  // Unsigned Held Notes report (11/9/26): admins only. Opens in its own FileMaker window.
  document.getElementById('unsignedHeldNotesBtn').addEventListener('click', () => {
    if (!isAppAdmin()) return;
    if (window.FileMaker) {
      window.FileMaker.PerformScript('Report: Unsigned Held Notes', '');
    } else {
      console.log('FileMaker not available - Report: Unsigned Held Notes');
    }
  });

  // Client File Filing report (12/3/26): admins only. Opens in its own FileMaker window.
  document.getElementById('clientFileFilingBtn').addEventListener('click', () => {
    if (!isAppAdmin()) return;
    if (window.FileMaker) {
      window.FileMaker.PerformScript('Report: Client File Filing', '');
    } else {
      console.log('FileMaker not available - Report: Client File Filing');
    }
  });

  // Client Check report (12/3/26): admins only, online only. Opens in its own FileMaker window.
  // Folded into source 12/17/26 from the "Dev - Patch Client menu: Client Check" patch.
  document.getElementById('clientCheckBtn').addEventListener('click', () => {
    if (!isAppAdmin()) return;
    if (window.FileMaker) {
      window.FileMaker.PerformScript('Report: Client Check', '');
    } else {
      console.log('FileMaker not available - Report: Client Check');
    }
  });

  // Header back button
  document.getElementById('backBtn').addEventListener('click', () => {
    const clientsPage = document.getElementById('clientsPage');
    const mainContent = document.getElementById('mainContent');
    const accountsPage = document.getElementById('accountsPage');
    const accountDetailsCard = document.querySelector('#accountsPage .details-card');
    const accountDetailsOpen = accountsPage && accountsPage.style.display !== 'none'
      && accountDetailsCard && accountDetailsCard.style.display !== 'none';

    if (clientsPage && clientsPage.style.display !== 'none' &&
        mainContent && mainContent.style.display !== 'none') {
      // --- Clients page: record open ---
      // If there is a previous client record, restore it (record-to-record back).
      // Otherwise close the record and return to the previous top-level page.
      if (previousChildData) {
        const saved = previousChildData;
        previousChildData = null;
        suppressHistoryOnce = true;
        renderInterface(saved);
      } else {
        mainContent.style.display = 'none';
        currentChild = null;
        document.getElementById('savebar').style.display = 'none';
        document.getElementById('backBtn').style.display = 'none';
        if (previousPage) {
          switchPage(previousPage, { skipReload: true });
        }
      }
    } else if (accountDetailsOpen && previousAccount) {
      // --- Accounts page: detail open, previous account exists ---
      // Restore the previous account record (record-to-record back).
      const prev = previousAccount;
      previousAccount = null;
      _populateAccountForm(prev);
    } else if (accountDetailsOpen) {
      // --- Accounts page: detail open, no previous account ---
      // Close the detail panel and show the list.
      accountDetailsCard.style.display = 'none';
      currentAccount = null;
      document.getElementById('savebar').style.display = 'none';
      document.getElementById('backBtn').style.display =
        previousPage ? '' : 'none';
    } else if (previousPage) {
      // --- Any other page: navigate to previous top-level page ---
      switchPage(previousPage, { skipReload: true });
    }
  });

  // Prompt before anything that leaves a screen with unsaved changes.
  // Capture phase, so this stops the click before the page's own handler runs.
  const leavesScreen = '.hamburger-menu-item[data-page], #backBtn, #clearBtn, #backToAccountsListBtn, .result-item, .account-item, .client-list-item, .btn-note-action, .cu-add-note-btn, .note-item[data-note-index]';
  let leaveConfirmed = false;
  document.addEventListener('click', (e) => {
    if (leaveConfirmed || document.getElementById('savebar').style.display === 'none') return;
    const target = e.target.closest(leavesScreen);
    if (!target || e.target.closest('.note-delete-btn')) return;
    e.stopPropagation();
    e.preventDefault();
    showConfirmModal('You have unsaved changes. If you leave this screen, they will be lost.', () => {
      discardUnsavedChanges();
      // Discarding redraws the provider rows, so find a replaced Add Note button again.
      const again = target.isConnected ? target : document.querySelector(`.cu-add-note-btn[data-cu-index="${target.dataset.cuIndex}"]`);
      leaveConfirmed = true;
      if (again) again.click();
      leaveConfirmed = false;
    }, 'Discard Changes');
  }, true);

  // Initialize in "New Client" state (hide content on first load)
  initializeNewClientState(false);
  initAccountsPage();
}

// Initialize interface to New Client state
function initializeNewClientState(showContent = true) {
  // Clear the form
  document.getElementById('firstName').value = '';
  document.getElementById('lastName').value = '';
  document.getElementById('clientId').value = '';
  document.getElementById('county').value = '';
  document.getElementById('serviceCoordinatorFirstName').value = '';
  document.getElementById('serviceCoordinatorLastName').value = '';
  document.getElementById('ifspStartDate').value = '';
  document.getElementById('language').value = '';
  document.getElementById('dob').value = '';
  currentClientUsers = [];
  displayClientUsers();

  // Clear address fields as well (was missing, caused previous address to persist)
  document.getElementById('addrStreet').value = '';
  document.getElementById('addrStreet2').value = '';
  document.getElementById('addrCity').value = '';
  document.getElementById('addrState').value = '';
  document.getElementById('addrZip').value = '';
  document.getElementById('addrStreet').value = '';
  document.getElementById('addrStreet2').value = '';
  document.getElementById('addrCity').value = '';
  document.getElementById('addrState').value = '';
  document.getElementById('addrZip').value = '';
  currentFamilyMembers = [];
  displayFamilyMembers();
  currentReminders = [];
  displayReminders();
  currentGoals = [];
  displayGoals();
  document.getElementById('interventionistNotes').value = '';
  document.getElementById('sessionNotesList').innerHTML = `
    <div class="empty-state">
      <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
        <rect x="10" y="8" width="28" height="32" rx="2" stroke="currentColor" stroke-width="2"/>
        <line x1="16" y1="16" x2="32" y2="16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        <line x1="16" y1="22" x2="28" y2="22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        <line x1="16" y1="28" x2="32" y2="28" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <p>Select a client to view session notes</p>
    </div>
  `;
  // Hide save button
  const saveBtn = document.getElementById('saveBtn');
  if (saveBtn) {
    document.getElementById('savebar').style.display = 'none';
  }

  // Show main content only when triggered by user action
  const mainContent = document.getElementById('mainContent');
  if (mainContent) mainContent.style.display = showContent ? '' : 'none';

  // Show/hide back button alongside mainContent
  const backBtnInit = document.getElementById('backBtn');
  if (backBtnInit) backBtnInit.style.display = showContent ? '' : 'none';

  currentChild = null;
}

// Handle search functionality
function handleSearch() {
  const searchFirstName = document.getElementById('searchFirstName').value.trim();
  const searchLastName = document.getElementById('searchLastName').value.trim();
  
  if (!searchFirstName && !searchLastName) {
    showModal('Please enter at least a first name or last name');
    return;
  }

  // Call FileMaker script to search
  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify({
      mode: 'search',
      firstName: searchFirstName,
      lastName: searchLastName
    }));
  } else {
    console.log('FileMaker not available - searching for:', { firstName: searchFirstName, lastName: searchLastName });
    // For testing without FileMaker
    displaySearchResults([
      { id: '1', firstName: 'John', lastName: 'Doe' },
      { id: '2', firstName: 'Jane', lastName: 'Smith' }
    ]);
  }
}

// Check for unsaved changes
function checkForChanges() {
  const firstName = document.getElementById('firstName').value.trim();
  const lastName = document.getElementById('lastName').value.trim();
  const clientId = document.getElementById('clientId').value.trim();
  const county = document.getElementById('county').value.trim();
  const serviceCoordinatorValues = getServiceCoordinatorValues();
  const serviceCoordinator = serviceCoordinatorValues.fullName;
  const interventionistNotes = document.getElementById('interventionistNotes').value;
  const saveBtn = document.getElementById('saveBtn');
  
  // Check if there are changes compared to current child data
  const ifspStartDate = document.getElementById('ifspStartDate').value;
  const language = document.getElementById('language').value.trim();
  const addrStreet = document.getElementById('addrStreet').value.trim();
  const addrStreet2 = document.getElementById('addrStreet2').value.trim();
  const addrCity = document.getElementById('addrCity').value.trim();
  const addrState = document.getElementById('addrState').value.trim();
  const addrZip = document.getElementById('addrZip').value.trim();

  const savedServiceCoordinator = getStoredServiceCoordinatorValues(currentChild);

  const hasChanges = currentChild ? 
    (firstName !== currentChild.firstName || lastName !== currentChild.lastName ||
     clientId !== (currentChild.clientId || '') ||
     county !== (currentChild.county || '') ||
     serviceCoordinatorValues.firstName !== savedServiceCoordinator.firstName ||
     serviceCoordinatorValues.lastName !== savedServiceCoordinator.lastName ||
     ifspStartDate !== (currentChild.ifspStartDate || '') ||
     language !== (currentChild.language || '') ||
     addrStreet !== (currentChild.addrStreet || '') || addrStreet2 !== (currentChild.addrStreet2 || '') ||
     addrCity !== (currentChild.addrCity || '') ||
     addrState !== (currentChild.addrState || '') || addrZip !== (currentChild.addrZip || '') ||
     JSON.stringify(currentFamilyMembers) !== JSON.stringify(currentChild.familyMembers || []) ||
     JSON.stringify(currentReminders) !== JSON.stringify(currentChild.reminders || []) ||
     JSON.stringify(currentGoals) !== JSON.stringify(currentChild.goals || []) ||
     JSON.stringify(currentClientUsers) !== JSON.stringify(currentChild.clientUser || []) ||
     interventionistNotes !== (currentChild.interventionistNotes || '')) :
    (firstName !== '' || lastName !== '' || clientId !== '' ||
     county !== '' || serviceCoordinatorValues.fullName !== '' ||
     ifspStartDate !== '' || language !== '' ||
     addrStreet !== '' || addrStreet2 !== '' || addrCity !== '' || addrState !== '' || addrZip !== '' ||
     currentFamilyMembers.length > 0 || currentClientUsers.length > 0 ||
     currentReminders.length > 0 || currentGoals.length > 0 || interventionistNotes !== '');
  
  if (hasChanges) {
    // Show button and turn it green for unsaved changes
    document.getElementById('savebar').style.display = '';
    saveBtn.style.background = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
    saveBtn.style.boxShadow = '0 2px 8px rgba(16, 185, 129, 0.3)';
    
    // Update button text based on whether it's a new client or editing existing
    const buttonText = currentChild ? 'Save' : 'Save New Client';
    const buttonTextNode = saveBtn.childNodes[2]; // Text node after SVG
    if (buttonTextNode && buttonTextNode.nodeType === Node.TEXT_NODE) {
      buttonTextNode.textContent = buttonText;
    }
  } else {
    // Hide button when no changes
    document.getElementById('savebar').style.display = 'none';
  }
}

// Handle save child
function handleSave() {
  const firstName = document.getElementById('firstName').value.trim();
  const lastName = document.getElementById('lastName').value.trim();
  const clientId = document.getElementById('clientId').value.trim();
  const county = document.getElementById('county').value.trim();
  const serviceCoordinatorValues = getServiceCoordinatorValues();
  const serviceCoordinator = serviceCoordinatorValues.fullName;
  const ifspStartDate = document.getElementById('ifspStartDate').value;
  const language = document.getElementById('language').value.trim();
  const addrStreet = document.getElementById('addrStreet').value.trim();
  const addrStreet2 = document.getElementById('addrStreet2').value.trim();
  const addrCity = document.getElementById('addrCity').value.trim();
  const addrState = document.getElementById('addrState').value.trim();
  const addrZip = document.getElementById('addrZip').value.trim();
  const interventionistNotes = document.getElementById('interventionistNotes').value;

  if (!firstName || !lastName) {
    showModal('Please enter both first and last name');
    return false;
  }

  const childData = {
    mode: 'save',
    id: currentChild?.id || null,
    firstName: firstName,
    lastName: lastName,
    clientId: clientId,
    county: county,
    serviceCoordinator: serviceCoordinator,
    serviceCoordinatorFirstName: serviceCoordinatorValues.firstName,
    serviceCoordinatorLastName: serviceCoordinatorValues.lastName,
    ifspStartDate: ifspStartDate,
    language: language,
    addrStreet: addrStreet,
    addrStreet2: addrStreet2,
    addrCity: addrCity,
    addrState: addrState,
    addrZip: addrZip,
    clientUser: currentClientUsers,
    familyMembers: currentFamilyMembers,
    reminders: currentReminders,
    goals: currentGoals,
    interventionistNotes: interventionistNotes
  };

  // 12/3/26: DOB can be typed when the record has none (hand-made or new client).
  // dob-entry.js marks a typed value with data-eis-typed and supplies __eisDobNorm.
  const dobEl = document.getElementById('dob');
  const typedDob = dobEl && dobEl.dataset.eisTyped === '1' && !dobEl.readOnly ? dobEl.value.trim() : '';
  if (typedDob) {
    const normalized = window.__eisDobNorm ? window.__eisDobNorm(typedDob) : typedDob;
    if (!normalized) {
      showModal('Please enter the date of birth as MM/DD/YYYY');
      return false;
    }
    childData.dob = normalized;
  }

  // Call FileMaker script to save
  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify(childData));
    
    // Update current child data to reflect saved state
    if (currentChild) {
      currentChild.firstName = firstName;
      currentChild.lastName = lastName;
      currentChild.clientId = clientId;
      currentChild.county = county;
      currentChild.serviceCoordinator = serviceCoordinator;
      currentChild.serviceCoordinatorFirstName = serviceCoordinatorValues.firstName;
      currentChild.serviceCoordinatorLastName = serviceCoordinatorValues.lastName;
      currentChild.ifspStartDate = ifspStartDate;
      currentChild.language = language;
      currentChild.addrStreet = addrStreet;
      currentChild.addrStreet2 = addrStreet2;
      currentChild.addrCity = addrCity;
      currentChild.addrState = addrState;
      currentChild.addrZip = addrZip;
      currentChild.clientUser = JSON.parse(JSON.stringify(currentClientUsers));
      currentChild.familyMembers = JSON.parse(JSON.stringify(currentFamilyMembers));
      currentChild.reminders = [...currentReminders];
      currentChild.goals = [...currentGoals];
      currentChild.interventionistNotes = interventionistNotes;
    }
    
    // Reset button color after save
    checkForChanges();
  } else {
    console.log('FileMaker not available - saving:', childData);
    showModal('Child saved successfully');
  }
  return true;
}

// Handle new client (clear form)
function handleClear() {
  // Navigate to clients page if currently on dashboard
  const dashboardPage = document.getElementById('dashboardPage');
  if (dashboardPage && dashboardPage.style.display !== 'none') {
    dashboardPage.style.display = 'none';
    updateSyncButton();
    document.getElementById('accountsPage').style.display = 'none';
    document.getElementById('clientsPage').style.display = '';
    const headerTitle = document.querySelector('.header-content h1');
    const headerSubtitle = document.querySelector('.header-subtitle');
    if (headerTitle) headerTitle.textContent = 'Client Management';
    if (headerSubtitle) headerSubtitle.textContent = 'Manage clients and session notes';
    document.querySelectorAll('.hamburger-menu-item').forEach(item => {
      item.classList.toggle('active', item.dataset.page === 'clients');
    });
  }

  // Show the client form
  const mainContent = document.getElementById('mainContent');
  if (mainContent) mainContent.style.display = '';

  // Show back button when a record is open
  const backBtnClear = document.getElementById('backBtn');
  if (backBtnClear) backBtnClear.style.display = '';

  // Call FileMaker script for new client
  if (window.FileMaker) {
    // Prevent FileMaker's response from overwriting the cleared address fields.
    suppressRenderAfterNewClient = true;
    isCreatingNewClient = true;
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify({
      mode: 'newClient'
    }));
  } else {
    console.log('FileMaker not available - creating new client');
  }
  
  // Clear the form
  document.getElementById('firstName').value = '';
  document.getElementById('lastName').value = '';
  document.getElementById('clientId').value = '';
  document.getElementById('county').value = '';
  document.getElementById('serviceCoordinatorFirstName').value = '';
  document.getElementById('serviceCoordinatorLastName').value = '';
  document.getElementById('ifspStartDate').value = '';
  document.getElementById('language').value = '';
  document.getElementById('dob').value = '';
  document.getElementById('addrStreet').value = '';
  document.getElementById('addrStreet2').value = '';
  document.getElementById('addrCity').value = '';
  document.getElementById('addrState').value = '';
  document.getElementById('addrZip').value = '';
  currentClientUsers = [];
  displayClientUsers();

  currentFamilyMembers = [];
  displayFamilyMembers();
  currentReminders = [];
  displayReminders();
  currentGoals = [];
  displayGoals();
  document.getElementById('interventionistNotes').value = '';
  document.getElementById('sessionNotesList').innerHTML = `
    <div class="empty-state">
      <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
        <rect x="10" y="8" width="28" height="32" rx="2" stroke="currentColor" stroke-width="2"/>
        <line x1="16" y1="16" x2="32" y2="16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        <line x1="16" y1="22" x2="28" y2="22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        <line x1="16" y1="28" x2="32" y2="28" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <p>Select a client to view session notes</p>
    </div>
  `;
  // Reset save button color
  const saveBtn = document.getElementById('saveBtn');
  if (saveBtn) {
    document.getElementById('savebar').style.display = 'none';
  }
  
  currentChild = null;
}

// Handle export session notes
function handleExport() {
  if (!isAppAdmin()) return;
  const exportTypeEl = document.querySelector('input[name="exportType"]:checked');
  const exportType = exportTypeEl ? exportTypeEl.value : 'sessionNotes';
  const isPayroll = exportType === 'payroll' || exportType === 'payrollNew';
  const isVoided = exportType === 'voidedNotes' || exportType === 'voidedNotesNew';
  // Contractor Invoices (New Only), 12/14/26 HS 128359: no date range; FileMaker
  // sends every finalized note not on an earlier contractor export.
  const isContractor = exportType === 'contractorInvoices';
  const mode = isPayroll ? 'exportPayroll'
    : isContractor ? 'exportContractorInvoices'
    : isVoided ? 'exportVoidedNotes'
    : 'exportSessionNotes';

  let payload = { mode };
  // New Only skips notes already sent on an earlier payroll export
  if (isPayroll) payload.newOnly = exportType === 'payrollNew';
  // New Only skips voids already sent on an earlier Voided Notes Report
  if (isVoided) payload.newOnly = exportType === 'voidedNotesNew';

  if (exportType !== 'sessionNotes' && !isContractor) {
    const startDate = document.getElementById('exportStartDate').value;
    const endDate = document.getElementById('exportEndDate').value;

    if (!startDate || !endDate) {
      showModal('Please select both a start date and an end date');
      return;
    }

    if (startDate > endDate) {
      showModal('Start date must be on or before the end date');
      return;
    }

    payload.startDate = startDate;
    payload.endDate = endDate;
  }

  document.getElementById('exportModal').style.display = 'none';

  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify(payload));
  } else {
    console.log('FileMaker not available - exporting:', payload);
  }
}

// Handle add note
function handleAddNote(serviceProvider) {
  if (!currentChild) {
    showModal('Please select a client first');
    return;
  }

  const payload = {
    mode: 'addNote',
    childId: currentChild.id,
    clientId: currentChild.clientId || '',
    county: currentChild.county || '',
    serviceCoordinator: currentChild.serviceCoordinator || '',
    serviceProvider: serviceProvider || null
  };

  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify(payload));
  } else {
    console.log('FileMaker not available - adding note:', payload);
  }
}

// Handle viewing an existing session note
function handleViewSessionNote(note) {
  if (!note) {
    console.error('No session note provided for viewSessionNote');
    return;
  }

  const payload = {
    mode: 'viewSessionNote',
    childId: currentChild?.id || null,
    noteId: note.id || note.__ID || note.noteId || note.rid || null,
    sessionNote: note
  };

  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify(payload));
  } else {
    console.log('FileMaker not available - viewing session note:', payload);
  }
}

// Display search results
function displaySearchResults(data) {
  console.log('displaySearchResults called with:', data);
  console.log('Type of data:', typeof data);
  
  const searchResults = document.getElementById('searchResults');
  
  // Parse data if it's a string
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
      console.log('Parsed data:', data);
    } catch (e) {
      console.error('Failed to parse search data:', e);
      searchResults.innerHTML = `
        <div class="empty-state">
          <p>Error parsing search results</p>
        </div>
      `;
      return;
    }
  }
  
  // Handle OData format from FileMaker
  let results = data;
  if (data && data.value) {
    // OData format - extract the value array
    results = data.value;
    console.log('Extracted value array, length:', results.length);
  }
  
  // Handle simple array format
  if (!Array.isArray(results)) {
    console.log('Results is not an array:', results);
    results = [];
  }
  
  console.log('Final results array length:', results.length);
  
  if (results.length === 0) {
    searchResults.innerHTML = `
      <div class="empty-state">
        <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
          <circle cx="24" cy="24" r="20" stroke="currentColor" stroke-width="2"/>
          <path d="M16 24H32M24 16V32" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <p>No clients found</p>
      </div>
    `;
    return;
  }

  let html = '<div class="results-list">';
  results.forEach(child => {
    // Support both formats: {id, firstName, lastName} and {__ID, firstName, lastName}
    const childId = child.id || child.__ID;
    console.log('Adding client:', child.firstName, child.lastName, 'ID:', childId);
    html += `
      <div class="result-item" onclick="window.loadChild('${childId}')">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" style="flex-shrink: 0;">
          <circle cx="10" cy="7" r="4" stroke="#0077aa" stroke-width="2"/>
          <path d="M4 18C4 14 6 12 10 12C14 12 16 14 16 18" stroke="#0077aa" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <strong>${child.firstName} ${child.lastName}</strong>
      </div>
    `;
  });
  html += '</div>';
  
  searchResults.innerHTML = html;
  console.log('Search results displayed successfully');
}

// Load child details
function loadChild(childId) {
  // Close search modal
  document.getElementById('searchModal').style.display = 'none';
  
  // Call FileMaker script to get client details
  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify({
      mode: 'getDetails',
      childId: childId
    }));
  } else {
    console.log('FileMaker not available - loading client from local JSON:', childId);
    renderInterface(DEV_CLIENT_DATA, DEV_USERS_DATA);
  }
}

// Main render function - called from FileMaker
function renderInterface(data, users) {
  console.log('renderInterface called with:', data);
  console.log('Type of data:', typeof data);
  
  if (!data) {
    console.error('No data provided to renderInterface');
    return;
  }

  // Parse data if it's a string
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
      console.log('Parsed data:', data);
    } catch (e) {
      console.error('Failed to parse data:', e);
      return;
    }
  }

  // Populate service coordinator select from users param
  if (users) {
    if (typeof users === 'string') {
      try { users = JSON.parse(users); } catch (e) { users = null; }
    }
    let userList = users;
    if (users && users.value && Array.isArray(users.value)) userList = users.value;
    if (Array.isArray(userList)) {
      currentUserList = userList;
      console.log('User list received:', userList.length, 'users');
    }
  }

  // Handle OData format - extract first client from value array
  if (data && data.value && Array.isArray(data.value) && data.value.length > 0) {
    console.log('OData format detected, extracting first client from value array');
    data = data.value[0];
  }

  // Snapshot raw data here (after unwrapping) for record-level back navigation.
  // If a different client is already open, push the previous raw data into the
  // back-navigation cache so the user can return to it.
  const incomingId = data.id || data.__ID;
  if (currentChild && lastRenderedChildRawData &&
      (currentChild.id || currentChild.__ID) !== incomingId) {
    previousChildData = lastRenderedChildRawData;
  }

  // Parse reminders into array
  let parsedReminders = data.reminders || [];
  if (typeof parsedReminders === 'string') {
    try { parsedReminders = JSON.parse(parsedReminders); } catch (e) {
      parsedReminders = parsedReminders ? [parsedReminders] : [];
    }
  }
  if (!Array.isArray(parsedReminders)) parsedReminders = [];
  currentReminders = parsedReminders;

  // Parse goals into array
  let parsedGoals = data.goals || [];
  if (typeof parsedGoals === 'string') {
    try { parsedGoals = JSON.parse(parsedGoals); } catch (e) {
      parsedGoals = parsedGoals ? [parsedGoals] : [];
    }
  }
  if (!Array.isArray(parsedGoals)) parsedGoals = [];
  currentGoals = parsedGoals;

  // Parse family members into array
  let parsedFamilyMembers = data.familyMembers || [];
  if (typeof parsedFamilyMembers === 'string') {
    try { parsedFamilyMembers = JSON.parse(parsedFamilyMembers); } catch (e) {
      parsedFamilyMembers = [];
    }
  }
  if (!Array.isArray(parsedFamilyMembers)) parsedFamilyMembers = [];
  currentFamilyMembers = parsedFamilyMembers;

  // Update current child - support both __ID and id
  if (!isCreatingNewClient || incomingId) {
    currentChild = {
    id: data.id || data.__ID,
    firstName: data.firstName,
    lastName: data.lastName,
    clientId: data.clientId || '',
    county: data.county || '',
    serviceCoordinator: data.serviceCoordinator || '',
    serviceCoordinatorFirstName: data.serviceCoordinatorFirstName || '',
    serviceCoordinatorLastName: data.serviceCoordinatorLastName || '',
    clientUser: JSON.parse(JSON.stringify(Array.isArray(data.clientUser) ? data.clientUser : [])),
    ifspStartDate: data.ifspStartDate || '',
    language: data.language || '',
    addrStreet: data.addrStreet || '',
    addrStreet2: data.addrStreet2 || '',
    addrCity: data.addrCity || '',
    addrState: data.addrState || '',
    addrZip: data.addrZip || '',
    familyMembers: JSON.parse(JSON.stringify(parsedFamilyMembers)),
    reminders: [...currentReminders],
    goals: [...currentGoals],
    interventionistNotes: data.interventionistNotes || '',
    status: data.status || '',
    inactiveServices: data.inactiveServices || ''
    };
  } else {
    // We're suppressing population for a new-client template; leave
    // `currentChild` null so the UI remains in a cleared New Client state.
    console.log('Suppressing population for new-client response (keeping form cleared)');
    isCreatingNewClient = false;
  }

  console.log('Setting firstName to:', data.firstName);
  console.log('Setting lastName to:', data.lastName);
  console.log('Using ID:', currentChild.id);

  // Populate form fields
  const firstNameInput = document.getElementById('firstName');
  const lastNameInput = document.getElementById('lastName');
  
  if (firstNameInput && lastNameInput) {
    firstNameInput.value = data.firstName || '';
    lastNameInput.value = data.lastName || '';
    document.getElementById('clientId').value = data.clientId || '';
    document.getElementById('county').value = data.county || '';
    setServiceCoordinatorValues(data.serviceCoordinatorFirstName, data.serviceCoordinatorLastName, data.serviceCoordinator || '');
    currentClientUsers = JSON.parse(JSON.stringify(Array.isArray(data.clientUser) ? data.clientUser : []));
    displayClientUsers();
    displayReminders();
    displayGoals();
    document.getElementById('interventionistNotes').value = data.interventionistNotes || '';
    document.getElementById('ifspStartDate').value = data.ifspStartDate || '';
    document.getElementById('language').value = data.language || '';
    // Read-only and filled by rClient Syncing. rClient sends a timestamp, so show just the date.
    document.getElementById('dob').value = String(data.dob || '').split(' ')[0];
    if (!suppressRenderAfterNewClient) {
      document.getElementById('addrStreet').value = data.addrStreet || '';
      document.getElementById('addrStreet2').value = data.addrStreet2 || '';
      document.getElementById('addrCity').value = data.addrCity || '';
      document.getElementById('addrState').value = data.addrState || '';
      document.getElementById('addrZip').value = data.addrZip || '';
    } else {
      // Clear the flag and leave the already-cleared inputs alone.
      suppressRenderAfterNewClient = false;
    }
    displayFamilyMembers();
    console.log('Form fields populated successfully');
  } else {
    console.error('Form fields not found!');
  }

  // Display session notes
  try {
    displaySessionNotes(data.sessionNotes || data.notes || []);
  } catch (error) {
    console.error('Failed to display session notes:', error);
    displaySessionNotes([]);
  }

  
  // Show main content
  const mainContent = document.getElementById('mainContent');
  if (mainContent) mainContent.style.display = '';

  // Delete Client: admins only, existing clients with no session notes
  updateDeleteClientBtn();
  updateClientStatusUi();
  syncRosterStatus();

  // Switch to clients page in case dashboard or accounts page is active.
  // switchPage will also show the back button because mainContent is now visible
  // (clientRecordOpen check) and hide the loading screen if still up.
  switchPage('clients');

  // Store this call's raw data for potential back navigation next time
  lastRenderedChildRawData = data;

  // Hide save button — no unsaved changes immediately after load
  document.getElementById('savebar').style.display = 'none';
  console.log('Interface rendered for client:', currentChild);
}

// Display session notes
// ===== FAMILY EMAIL BADGE (9/23/26) =====
// emailStatus / emailSentTS / emailSentTo come from SessionNote::asJSONClientArray
// and ::asJSONDashboardArray. Blank or "Skipped" shows nothing.
function emailBadgeHtml(note) {
  const status = String(note?.emailStatus || '').trim();
  const when = String(note?.emailSentTS || '').trim().split(' ')[0];
  const to = String(note?.emailSentTo || '').trim();
  if (status === 'Sent') {
    const title = 'Emailed to family' + (to ? ' (' + to + ')' : '') + (when ? ' on ' + when : '');
    return `<span class="note-status note-status--sent" title="${escapeHtml(title)}">&#9993; Sent${when ? ' ' + escapeHtml(when) : ''}</span>`;
  }
  if (status === 'Sending') return '<span class="note-status note-status--sending">&#9993; Sending</span>';
  if (status === 'Waiting for Sync') return '<span class="note-status note-status--sending" title="Sealed offline - the family email goes out after this device syncs">&#9993; Waiting for sync</span>';
  if (status === 'Failed') return '<span class="note-status note-status--email-failed" title="The family email failed and will retry">&#9993; Email failed</span>';
  if (status === 'No Recipient') return '<span class="note-status note-status--no-email" title="No family member is marked preferred by this interventionist with an email address">Not emailed</span>';
  return '';
}

function displaySessionNotes(notes) {
  const notesList = document.getElementById('sessionNotesList');

  // Normalize notes payload across supported formats
  if (typeof notes === 'string') {
    try {
      notes = JSON.parse(notes);
    } catch (error) {
      console.error('Failed to parse session notes string:', error);
      notes = [];
    }
  }

  if (notes && notes.value && Array.isArray(notes.value)) {
    notes = notes.value;
  }

  if (!Array.isArray(notes)) {
    notes = [];
  }

  const getNoteTimestamp = (note) => {
    const raw = String(note?.date || note?.noteDate || note?.createdAt || '').trim();
    if (!raw) return Number.NEGATIVE_INFINITY;

    const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) {
      const [, year, month, day] = isoMatch;
      return Date.UTC(Number(year), Number(month) - 1, Number(day));
    }

    const usMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (usMatch) {
      const [, month, day, year] = usMatch;
      return Date.UTC(Number(year), Number(month) - 1, Number(day));
    }

    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? Number.NEGATIVE_INFINITY : parsed.getTime();
  };

  const sortedNotes = [...notes].sort((a, b) => getNoteTimestamp(b) - getNoteTimestamp(a));
  sessionNotes = sortedNotes;
  updateDeleteClientBtn();
  const canDeleteAny = isAppAdmin();

  if (!sortedNotes || sortedNotes.length === 0) {
    notesList.innerHTML = `
      <div class="empty-state">
        <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
          <rect x="10" y="8" width="28" height="32" rx="2" stroke="currentColor" stroke-width="2"/>
          <line x1="16" y1="16" x2="32" y2="16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="16" y1="22" x2="28" y2="22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="16" y1="28" x2="32" y2="28" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <p>No session notes available</p>
      </div>
    `;
    return;
  }

  let html = '';
  sortedNotes.forEach((note, index) => {
    const noteDateRaw = note.date || note.noteDate || note.createdAt || '';
    const noteDate = formatDisplayDate(noteDateRaw);
    const noteText = note.note || note.text || note.sessionNote || '';
    const noteStatus = String(note.status || '').trim();
    const isDraft = noteStatus.toLowerCase() === 'draft';
    // Held / Cancelled / No Show etc. Absent until SessionNote::asJSONClientArray
    // is updated to include it, so treat it as optional.
    const sessionStatus = String(note.sessionStatus || '').trim();
    const isVoid = noteStatus.toLowerCase() === 'void';
    const revisionNumber = Number(note.revisionNumber) || 0;
    const statusClass = isDraft ? ' note-status--draft'
      : isVoid ? ' note-status--void'
      : (noteStatus.toLowerCase() === 'final' ? ' note-status--final' : '');

    html += `
      <div class="note-item${isDraft ? ' note-item--draft' : ''}${isVoid ? ' note-item--void' : ''}" data-note-index="${index}">
        <div class="note-header">
          <span class="note-date">${noteDate}</span>
          <div class="note-header-right">
            ${revisionNumber ? `<span class="note-revision">Rev ${revisionNumber}</span>` : ''}
            ${sessionStatus ? `<span class="note-session-status">${escapeHtml(sessionStatus)}</span>` : ''}
            ${noteStatus ? `<span class="note-status${statusClass}">${escapeHtml(noteStatus)}</span>` : ''}
            ${emailBadgeHtml(note)}
            ${isDraft || canDeleteAny ? `
            <button class="note-delete-btn" data-note-index="${index}" title="${isDraft ? 'Delete draft' : 'Delete session note'}">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                <path d="M3 4h10M6 4V2h4v2M5 4v9a1 1 0 001 1h4a1 1 0 001-1V4" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
              Delete
            </button>` : ''}
          </div>
        </div>
        <div class="note-content">${noteText}</div>
      </div>
    `;
  });
  
  notesList.innerHTML = html;

  const renderedNoteItems = notesList.querySelectorAll('.note-item[data-note-index]');
  renderedNoteItems.forEach((noteItem) => {
    noteItem.addEventListener('click', () => {
      const noteIndex = Number(noteItem.dataset.noteIndex);
      const selectedNote = Number.isNaN(noteIndex) ? null : sortedNotes[noteIndex];
      if (!selectedNote) {
        console.error('Unable to resolve clicked session note');
        return;
      }
      handleViewSessionNote(selectedNote);
    });
  });

  // Delete buttons: Draft notes for everyone, any note for admins (10/7/26)
  notesList.querySelectorAll('.note-delete-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation(); // prevent triggering handleViewSessionNote
      const noteIndex = Number(btn.dataset.noteIndex);
      const note = Number.isNaN(noteIndex) ? null : sortedNotes[noteIndex];
      if (!note) return;
      const noteId = note.id || note.__ID || note.noteId || note.rid || null;
      const noteStatus = String(note.status || '').trim();
      const isDraft = noteStatus.toLowerCase() === 'draft';
      showConfirmModal(
        isDraft
          ? 'This will permanently delete this draft session note. This action cannot be undone.'
          : `This will permanently delete this ${noteStatus ? noteStatus.toLowerCase() + ' ' : ''}session note, including its signed record. This action cannot be undone.`,
        () => {
          sessionNotes = sessionNotes.filter(n => n !== note);
          if (window.FileMaker) {
            window.FileMaker.PerformScript('Manage: Client', JSON.stringify({
              mode: 'deleteSessionNote',
              noteId,
              childId: currentChild?.id || null
            }));
          } else {
            console.log('FileMaker not available - deleteSessionNote:', noteId);
          }
          // Remove the note from the displayed list immediately. Manage: Client
          // pushes the real list back afterwards (refreshSessionNotes).
          const noteItem = btn.closest('.note-item');
          if (noteItem) noteItem.remove();
          updateDeleteClientBtn();
          if (notesList.querySelectorAll('.note-item').length === 0) {
            notesList.innerHTML = `
              <div class="empty-state">
                <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
                  <rect x="10" y="8" width="28" height="32" rx="2" stroke="currentColor" stroke-width="2"/>
                  <line x1="16" y1="16" x2="32" y2="16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                  <line x1="16" y1="22" x2="28" y2="22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                  <line x1="16" y1="28" x2="32" y2="28" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                </svg>
                <p>No session notes available</p>
              </div>
            `;
          }
        }
      );
    });
  });
}

// Update client ID after new client is saved - called from FileMaker
function updateClientId(clientId) {
  console.log('updateClientId called with:', clientId);
  
  if (!clientId) {
    console.error('No client ID provided');
    return;
  }
  
  // Parse if it's a JSON string
  let id = clientId;
  if (typeof clientId === 'string' && clientId.startsWith('{')) {
    try {
      const parsed = JSON.parse(clientId);
      id = parsed.id || parsed.__ID || clientId;
    } catch (e) {
      // Not JSON, use as-is
    }
  }
  
  const firstName = document.getElementById('firstName').value.trim();
  const lastName = document.getElementById('lastName').value.trim();
  const clientIdValue = document.getElementById('clientId').value.trim();
  const county = document.getElementById('county').value.trim();
  const serviceCoordinatorValues = getServiceCoordinatorValues();
  const serviceCoordinator = serviceCoordinatorValues.fullName;
  const interventionistNotes = document.getElementById('interventionistNotes').value;
  const ifspStartDateVal = document.getElementById('ifspStartDate').value;
  const languageVal = document.getElementById('language').value.trim();
  const addrStreetVal = document.getElementById('addrStreet').value.trim();
  const addrStreet2Val = document.getElementById('addrStreet2').value.trim();
  const addrCityVal = document.getElementById('addrCity').value.trim();
  const addrStateVal = document.getElementById('addrState').value.trim();
  const addrZipVal = document.getElementById('addrZip').value.trim();

  // Update current child with the new ID
  currentChild = {
    id: id,
    firstName: firstName,
    lastName: lastName,
    clientId: clientIdValue,
    county: county,
    serviceCoordinator: serviceCoordinator,
    serviceCoordinatorFirstName: serviceCoordinatorValues.firstName,
    serviceCoordinatorLastName: serviceCoordinatorValues.lastName,
    clientUser: currentClientUsers,
    ifspStartDate: ifspStartDateVal,
    language: languageVal,
    addrStreet: addrStreetVal,
    addrStreet2: addrStreet2Val,
    addrCity: addrCityVal,
    addrState: addrStateVal,
    addrZip: addrZipVal,
    familyMembers: [...currentFamilyMembers],
    reminders: [...currentReminders],
    goals: [...currentGoals],
    interventionistNotes: interventionistNotes
  };

  console.log('Client ID updated:', id);
  
  // Hide save button since we just saved
  const saveBtn = document.getElementById('saveBtn');
  if (saveBtn) {
    document.getElementById('savebar').style.display = 'none';
  }
  
  console.log('Interface updated with client ID:', currentChild);
}

// ===== REMINDERS (1.7.8, 12/17/26) =====
// An entry is a plain string (everyone on the child sees it) or, from 1.7.8,
// { text, for, forName } addressed to one interventionist by staff ID.
// Admins see and add every kind; everyone else sees shared reminders plus
// their own, and adds shared ones. Targeted reminders still sync to every
// device on the child: they are filtered on screen, not secret.
// Entries this user cannot see stay in currentReminders, so a save keeps them.
function reminderText(entry) {
  if (entry && typeof entry === 'object') return String(entry.text || '');
  return String(entry ?? '');
}

function reminderTarget(entry) {
  return entry && typeof entry === 'object' ? String(entry.for || '') : '';
}

function reminderVisible(entry) {
  const target = reminderTarget(entry);
  return !target || isAppAdmin() || target === myStaffId();
}

// Interventionists on this child, for the admin "For" picker: [{ id, name }]
function reminderRecipients() {
  const seen = new Map();
  (currentClientUsers || []).forEach(cu => {
    const id = String(cu.userId || '');
    if (!id || seen.has(id)) return;
    const u = currentUserList.find(x => String(x.staffId || x.userId || '') === id);
    const name = u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : String(cu.user || '').trim();
    seen.set(id, { id, name: name || id });
  });
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function renderReminderFor() {
  const sel = document.getElementById('reminderFor');
  if (!sel) return;
  if (!isAppAdmin()) {
    sel.hidden = true;
    sel.value = '';
    return;
  }
  const keep = sel.value;
  const people = reminderRecipients();
  sel.innerHTML = '<option value="">For: Everyone</option>' +
    people.map(p => `<option value="${escapeHtml(p.id)}">For: ${escapeHtml(p.name)}</option>`).join('');
  sel.value = people.some(p => p.id === keep) ? keep : '';
  sel.hidden = people.length === 0;
}

// Display reminders list
function displayReminders() {
  renderReminderFor();
  const list = document.getElementById('remindersList');
  if (!list) return;
  const me = myStaffId();
  const shown = (currentReminders || [])
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => reminderVisible(entry) && reminderText(entry).trim() !== '');
  if (shown.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = shown.map(({ entry, index }) => {
    const target = reminderTarget(entry);
    let tag = '';
    if (target) {
      const label = target === me ? 'For you' : `For ${entry.forName || target}`;
      tag = `<span class="reminder-for-tag">${escapeHtml(label)}</span>`;
    }
    return `
    <div class="reminder-item${target ? ' reminder-item-targeted' : ''}">
      <span class="reminder-text">${tag}${escapeHtml(reminderText(entry))}</span>
      <button class="reminder-delete-btn" aria-label="Delete reminder" onclick="window.deleteReminder(${index})">&#x2715;</button>
    </div>`;
  }).join('');
}

// Add a reminder. Admins may address it to one interventionist.
function addReminder() {
  const input = document.getElementById('reminderInput');
  const text = input.value.trim();
  if (!text) return;
  const sel = document.getElementById('reminderFor');
  const target = isAppAdmin() && sel && !sel.hidden ? sel.value : '';
  if (target) {
    const person = reminderRecipients().find(p => p.id === target);
    currentReminders.push({ text, for: target, forName: person ? person.name : '' });
  } else {
    currentReminders.push(text);
  }
  input.value = '';
  displayReminders();
  checkForChanges();
}

// Delete a reminder by its index in currentReminders (not its place on screen)
function deleteReminder(index) {
  const entry = currentReminders[index];
  if (entry === undefined || !reminderVisible(entry)) return;
  currentReminders.splice(index, 1);
  displayReminders();
  checkForChanges();
}

window.deleteReminder = deleteReminder;

// ===== MY NOTES (1.7.8, 12/17/26) =====
// Private notes live on this user's own ClientUser rows (ClientUser::notes).
// The Interventionist privilege set shows each person only their own rows, so
// other interventionists never receive them; admins can see all rows.
// One person can have several rows on a child (one per service): the box
// shows the first non-empty one and an edit writes the same text to all.
// Hidden when the user has no row here, or the file predates 1.7.8 (its
// ClientUser::asJSON sends no "notes" key, so there is nowhere to save).
function myClientUserRows() {
  const me = myStaffId();
  if (!me) return [];
  return (currentClientUsers || []).filter(cu => String(cu.userId || '') === me);
}

function privateNotesSupported() {
  return (currentClientUsers || []).some(cu => cu.__ID && Object.prototype.hasOwnProperty.call(cu, 'notes'));
}

function renderMyNotes() {
  const card = document.getElementById('myNotesCard');
  const box = document.getElementById('myNotes');
  if (!card || !box) return;
  const rows = myClientUserRows();
  const show = !!currentChild?.id && rows.length > 0 && privateNotesSupported();
  card.hidden = !show;
  if (!show) {
    box.value = '';
    return;
  }
  const text = (rows.find(cu => String(cu.notes || '').trim() !== '') || {}).notes || '';
  if (document.activeElement !== box) box.value = text;
}

function onMyNotesInput() {
  const box = document.getElementById('myNotes');
  if (!box) return;
  myClientUserRows().forEach(cu => { cu.notes = box.value; });
  checkForChanges();
}

// Display goals list
function displayGoals() {
  const list = document.getElementById('goalsList');
  if (!list) return;
  if (!currentGoals || currentGoals.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = currentGoals.map((text, i) => `
    <div class="goal-item">
      <span class="goal-text">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span>
      <button class="goal-delete-btn" aria-label="Delete goal" onclick="window.deleteGoal(${i})">&#x2715;</button>
    </div>
  `).join('');
}

// Add a goal
function addGoal() {
  const input = document.getElementById('goalInput');
  const text = input.value.trim();
  if (!text) return;
  currentGoals.push(text);
  input.value = '';
  displayGoals();
  checkForChanges();
}

// Delete a goal by index
function deleteGoal(index) {
  currentGoals.splice(index, 1);
  displayGoals();
  checkForChanges();
}

window.deleteGoal = deleteGoal;

// Display family members list
function displayFamilyMembers() {
  const list = document.getElementById('familyMembersList');
  if (!list) return;
  const esc = s => (s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (!currentFamilyMembers || currentFamilyMembers.length === 0) {
    list.innerHTML = '<p class="family-members-empty">No family members added yet.</p>';
    return;
  }
  const editorStaffId = preferredEditorStaffId();
  const isAdmin = isAppAdmin();
  const staff = isAdmin ? assignedStaff() : [];
  const toggleTitle = editorStaffId
    ? 'Your preferred contact for this child'
    : 'Default preferred contact - used by each interventionist until they pick their own';
  list.innerHTML = currentFamilyMembers.map((m, i) => {
    const preferredBy = staff.filter(s => isPreferredFor(m, s.staffId)).map(s => s.name);
    return `
    <div class="family-member-row" data-index="${i}">
      <input type="text" class="fm-input" data-index="${i}" data-field="name" value="${esc(m.name)}" placeholder="Full name" />
      <input type="text" class="fm-input" data-index="${i}" data-field="role" value="${esc(m.role)}" placeholder="Role" />
      <input type="text" class="fm-input" data-index="${i}" data-field="phone" value="${esc(m.phone)}" placeholder="Phone" />
      <input type="text" class="fm-input" data-index="${i}" data-field="email" value="${esc(m.email)}" placeholder="Email" />
      <label class="toggle-switch family-member-preferred-toggle" title="${toggleTitle}">
        <input type="checkbox" data-index="${i}" data-field="preferred" ${isPreferredFor(m, editorStaffId) ? 'checked' : ''} />
        <span class="toggle-switch-slider"></span>
      </label>
      <button class="reminder-delete-btn" aria-label="Remove member" onclick="window.deleteFamilyMember(${i})">&#x2715;</button>
      ${isAdmin && staff.length ? `<div class="family-member-preferred-by">Preferred by: ${preferredBy.length ? esc(preferredBy.join(', ')) : 'no one'}</div>` : ''}
    </div>`;
  }).join('');
}

// Preferred family contact is per interventionist (10/28/26). `preferred` is
// the default every interventionist starts with; `preferredBy` holds the
// choices of the ones who changed it, { "<staffId>": true|false }. Admins edit
// the default and see each assigned interventionist's choice. SessionNote:
// Email Sealed PDF (Server) emails the members preferred by the note's
// interventionist (SessionNote::earlyInterventionist is the staff ID).
function isPreferredFor(m, staffId) {
  const by = m?.preferredBy;
  if (staffId && by && Object.prototype.hasOwnProperty.call(by, staffId)) return by[staffId] === true;
  return m?.preferred === true || m?.preferred === 1 || m?.preferred === 'true';
}

// Whose choice the toggle edits: the interventionist's own, or the default for
// admins. Falls back to the default when the staff ID isn't known yet.
function preferredEditorStaffId() {
  return isAppAdmin() ? '' : myStaffId();
}

function setPreferred(idx, checked) {
  const staffId = preferredEditorStaffId();
  if (!staffId) {
    currentFamilyMembers[idx].preferred = checked;
    return;
  }
  // Record this interventionist's choice for every member, not just this one,
  // so a later change to the default doesn't move their other picks.
  currentFamilyMembers.forEach((m, i) => {
    const value = i === idx ? checked : isPreferredFor(m, staffId);
    m.preferredBy = { ...(m.preferredBy || {}), [staffId]: value };
  });
}

// Interventionists on this child (one entry per staff ID), for the admin view.
function assignedStaff() {
  const seen = new Set();
  return currentClientUsers.reduce((out, cu) => {
    const staffId = String(cu?.userId || '');
    if (!staffId || seen.has(staffId)) return out;
    seen.add(staffId);
    const u = currentUserList.find(x => String(x.staffId || x.userId || x.__ID) === staffId);
    const name = cu.user || (u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() : '') || staffId;
    out.push({ staffId, name });
    return out;
  }, []);
}

// Add an empty family member row
function addFamilyMember() {
  currentFamilyMembers.push({ name: '', role: '', phone: '', email: '', preferred: false });
  displayFamilyMembers();
  const newIdx = currentFamilyMembers.length - 1;
  const newInput = document.querySelector(`#familyMembersList [data-index="${newIdx}"][data-field="name"]`);
  if (newInput) newInput.focus();
  checkForChanges();
}

// Delete a family member by index
function deleteFamilyMember(index) {
  currentFamilyMembers.splice(index, 1);
  displayFamilyMembers();
  checkForChanges();
}

window.deleteFamilyMember = deleteFamilyMember;

// Handle input/change events inside the clientUsersList
function handleClientUserChange(e) {
  const el = e.target.closest('[data-cu-index]');
  if (!el) return;
  // Avoid double-firing: input fires on text/number/date, change fires on select
  if (e.type === 'input' && el.tagName === 'SELECT') return;
  if (e.type === 'change' && el.tagName !== 'SELECT') return;

  const idx = Number(el.dataset.cuIndex);
  const field = el.dataset.cuField;
  if (currentClientUsers[idx] === undefined) return;

  currentClientUsers[idx][field] = el.value;

  // When userId changes, also sync the display name (user field)
  if (field === 'userId') {
    const matched = currentUserList.find(u => (u.staffId || u.userId || u.__ID) === el.value);
    currentClientUsers[idx].user = matched
      ? `${matched.firstName || ''} ${matched.lastName || ''}`.trim()
      : '';
    if (isAppAdmin()) displayFamilyMembers();
  }

  checkForChanges();
}

// Display client users (service providers) list
function displayClientUsers() {
  const list = document.getElementById('clientUsersList');
  if (!list) return;
  if (!currentClientUsers || currentClientUsers.length === 0) {
    list.innerHTML = '<p class="client-users-empty">No service providers on record.</p>';
    renderMyNotes();
    renderReminderFor();
    return;
  }
  const esc = s => (s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const isoDate = v => (v ? String(v).split('T')[0] : '');

  const userOptions = currentUserList.map(u => {
    const name = `${u.firstName || ''} ${u.lastName || ''}`.trim();
    // 12/7/26 HS 128301: Inactive accounts drop out of the picker, except on a row that already has them.
    return { id: u.staffId || u.userId || u.__ID, name, inactive: String(u.status || '').toLowerCase() === 'inactive' };
  });

  const isAdmin = isAppAdmin();

  list.innerHTML = currentClientUsers.map((cu, i) => {
    const selectedId = cu.userId || '';
    const optionsHtml = userOptions
      .filter(u => !u.inactive || u.id === selectedId)
      .map(u =>
        `<option value="${esc(u.id)}"${u.id === selectedId ? ' selected' : ''}>${esc(u.name)}${u.inactive ? ' (inactive)' : ''}</option>`
      ).join('');
    const inactive = isServiceInactive(cu);
    // A finished service takes no new notes from the interventionist; admins can still add a late one.
    const addNoteHidden = inactive && !isAdmin ? ' style="visibility:hidden"' : '';

    return `
      <div class="client-user-row${inactive ? ' is-inactive' : ''}">
        <select class="cu-input" data-cu-index="${i}" data-cu-field="userId">
          <option value="">Select…</option>
          ${optionsHtml}
        </select>
        <input type="text"   class="cu-input" data-cu-index="${i}" data-cu-field="methodAbbr" value="${esc(cu.methodAbbr)}" placeholder="Code" />
        <input type="text"   class="cu-input" data-cu-index="${i}" data-cu-field="frequency"  value="${esc(cu.frequency)}"  placeholder="Frequency" />
        <input type="number" class="cu-input" data-cu-index="${i}" data-cu-field="duration"   value="${esc(cu.duration)}"   placeholder="Dur." min="0" />
        <input type="date"   class="cu-input" data-cu-index="${i}" data-cu-field="dateStart"  value="${isoDate(cu.dateStart)}" />
        <input type="date"   class="cu-input" data-cu-index="${i}" data-cu-field="dateEnd"    value="${isoDate(cu.dateEnd)}" />
        <button class="btn btn-add cu-add-note-btn" data-cu-index="${i}" type="button"${addNoteHidden}>
          <svg class="icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d="M3 2h7l3 3v9a1 1 0 01-1 1H3a1 1 0 01-1-1V3a1 1 0 011-1z" stroke="currentColor" stroke-width="1.75"/>
            <path d="M5 8H11M5 11H9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          Add Note
        </button>
        <div class="cu-status">${serviceStatusCellHtml(cu, i, inactive, isAdmin)}</div>
        <button class="reminder-delete-btn cu-delete-btn" data-cu-index="${i}" type="button" aria-label="Remove service provider">&#x2715;</button>
      </div>
    `;
  }).join('');
  // The admin "Preferred by" lines name these interventionists.
  if (isAdmin) displayFamilyMembers();
  // 1.7.8: My notes and the reminder "For" list follow the provider rows.
  renderMyNotes();
  renderReminderFor();
}

// Add an empty service provider row
function addClientUser() {
  currentClientUsers.push({ userId: '', user: '', methodAbbr: '', frequency: '', duration: '', dateStart: '', dateEnd: '' });
  displayClientUsers();
  const newIdx = currentClientUsers.length - 1;
  const newSelect = document.querySelector(`#clientUsersList [data-cu-index="${newIdx}"][data-cu-field="userId"]`);
  if (newSelect) newSelect.focus();
  checkForChanges();
}

// Delete a service provider by index
function deleteClientUser(index) {
  currentClientUsers.splice(index, 1);
  displayClientUsers();
  checkForChanges();
}

// Duration input formatting (h:mm)
// ===== Role multi-select helpers =====
function getRoles() {
  return Array.from(document.querySelectorAll('#accountRoleDropdown input[type="checkbox"]:checked'))
    .map(cb => cb.value);
}

function setRoles(roles) {
  const vals = Array.isArray(roles) ? roles : (roles ? [roles] : []);
  document.querySelectorAll('#accountRoleDropdown input[type="checkbox"]').forEach(cb => {
    cb.checked = vals.includes(cb.value);
  });
  updateRolePills();
}

function clearRoles() {
  document.querySelectorAll('#accountRoleDropdown input[type="checkbox"]').forEach(cb => { cb.checked = false; });
  updateRolePills();
}

function updateRolePills() {
  const selected = getRoles();
  const display = document.getElementById('accountRolePills');
  if (!display) return;
  if (selected.length === 0) {
    display.innerHTML = '<span class="role-placeholder">Select roles…</span>';
  } else {
    display.innerHTML = selected.map(r => `<span class="role-pill">${r}</span>`).join('');
  }
}

// A supervisor only counts for the matching role (9/17/26). The select keeps
// whatever value it last had while it is hidden, so read it through here -
// never straight off the element.
function supervisorValueFor(roleName, selectId) {
  if (!getRoles().includes(roleName)) return '';
  const el = document.getElementById(selectId);
  return (el && el.value) || '';
}

// Admin-only client actions (10/7/26): delete any session note, and delete a
// client that has no session notes. `me` arrives with the dashboard on startup
// (Dashboard: Session Notes). Unknown means not admin here, unlike the Accounts
// page - Manage: Client refuses the delete anyway.
function isAppAdmin() {
  return dashboardNotesState.me?.isAdmin === true || accountsMe?.isAdmin === true;
}

// Export is admins only (10/14/26). Hidden until `me` says admin.
// 10/29/26: Export moved into the hamburger menu, next to the Child Not Present Report.
function updateExportBtn() {
  const show = isAppAdmin() ? '' : 'none';
  ['exportBtn', 'childNotPresentReportBtn', 'hamburgerAdminDivider'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = show;
  });
  // Reinstate Clients needs the server: DeletedClient is not synced to the offline file.
  const reinstateBtn = document.getElementById('reinstateClientsBtn');
  if (reinstateBtn) reinstateBtn.style.display = isAppAdmin() && !isOfflineMode ? '' : 'none';
  // Unsigned Held Notes reads every note, which only the server has.
  const unsignedBtn = document.getElementById('unsignedHeldNotesBtn');
  if (unsignedBtn) unsignedBtn.style.display = isAppAdmin() && !isOfflineMode ? '' : 'none';
  // Client File Filing reads every note and the K: results, which only the server has.
  const filingBtn = document.getElementById('clientFileFilingBtn');
  if (filingBtn) filingBtn.style.display = isAppAdmin() && !isOfflineMode ? '' : 'none';
  // Client Check reads every client and sync record, which only the server has.
  const checkBtn = document.getElementById('clientCheckBtn');
  if (checkBtn) checkBtn.style.display = isAppAdmin() && !isOfflineMode ? '' : 'none';
}

function updateDeleteClientBtn() {
  const deleteClientBtn = document.getElementById('deleteClientBtn');
  if (!deleteClientBtn) return;
  deleteClientBtn.style.display = currentChild?.id && isAppAdmin() && sessionNotes.length === 0 ? '' : 'none';
}

// ===== Active / inactive status (10/21/26) =====
// Client::status ("Inactive" or empty) hides the child from everyone but admins.
// Client::inactiveServices holds one "<staffId>|<method>" per finished service;
// that interventionist stops seeing the child. Both live on Client because the
// rClient sync recreates ClientUser rows. Client: Set Status (full access) makes
// every change and enforces the rules: admins change anything, anyone else can
// only mark their own service inactive, only admins reactivate.

function isChildInactive() {
  return String(currentChild?.status || '').trim().toLowerCase() === 'inactive';
}

// ClientUser::asJSON sends serviceKey. Rebuild it the same way for an older
// calc that doesn't (its "methodAbbr" is ClientUser::method). Unsaved rows have none.
function serviceKeyFor(cu) {
  if (cu?.serviceKey) return String(cu.serviceKey);
  if (!cu?.__ID || !cu.userId) return '';
  return `${cu.userId}|${cu.method || cu.methodAbbr || ''}`;
}

function isServiceInactive(cu) {
  const key = serviceKeyFor(cu);
  if (!key) return false;
  return String(currentChild?.inactiveServices || '')
    .split(/\r\n|\r|\n/)
    .some(line => line.trim() === key);
}

// `me` only carries the UserAccount id; service keys use the staff ID, so
// look it up in the user list. Empty when unknown.
function myStaffId() {
  const meId = dashboardNotesState.me?.id || accountsMe?.id;
  if (!meId) return '';
  const me = currentUserList.find(u => u.__ID === meId);
  return String(me?.staffId || me?.userId || '');
}

function serviceStatusCellHtml(cu, index, inactive, isAdmin) {
  if (!serviceKeyFor(cu)) return '';
  if (inactive) {
    return isAdmin
      ? `<button class="btn btn-secondary cu-status-btn" data-cu-index="${index}" data-status="Active" type="button">Reactivate</button>`
      : '<span class="status-badge-inactive">Inactive</span>';
  }
  // 10/27/26: Interventionists only get the button on their own service - Client: Set Status refuses the rest anyway.
  const mine = String(cu.userId || '') !== '' && String(cu.userId) === myStaffId();
  if (!isAdmin && !mine) return '';
  return `<button class="btn btn-secondary cu-status-btn" data-cu-index="${index}" data-status="Inactive" type="button">Mark Inactive</button>`;
}

function updateClientStatusUi() {
  const badge = document.getElementById('clientStatusBadge');
  const btn = document.getElementById('clientStatusBtn');
  const inactive = isChildInactive();
  if (badge) badge.style.display = currentChild?.id && inactive ? '' : 'none';
  if (btn) {
    btn.style.display = currentChild?.id && isAppAdmin() ? '' : 'none';
    btn.textContent = inactive ? 'Reactivate Client' : 'Mark Client Inactive';
  }
}

// The dashboard roster is only loaded with the dashboard, so carry the open
// client's status into it - otherwise the Inactive tag waits for a full reload.
function syncRosterStatus() {
  if (!currentChild?.id) return;
  const entry = dashboardClientsState.clients.find(c => c.__ID === currentChild.id);
  if (!entry || (entry.status || '') === (currentChild.status || '')) return;
  entry.status = currentChild.status || '';
  renderDashboardClients();
}

// A status change reloads the child from FileMaker, which would throw away edits.
function statusChangeBlockedByEdits() {
  if (document.getElementById('savebar').style.display !== 'none') {
    showModal('Save or cancel your changes before changing a status.');
    return true;
  }
  return false;
}

function sendStatusChange(payload) {
  const param = { ...payload, clientId: currentChild.id };
  if (window.FileMaker) {
    window.FileMaker.PerformScript('Client: Set Status', JSON.stringify(param));
    return;
  }
  // Dev mode: apply the change locally so the page can be checked without FileMaker
  console.log('FileMaker not available - status change:', param);
  if (param.mode === 'client') {
    currentChild.status = param.status;
  } else {
    const keys = String(currentChild.inactiveServices || '').split(/\r\n|\r|\n/).filter(k => k && k !== param.serviceKey);
    if (param.status === 'Inactive') keys.push(param.serviceKey);
    currentChild.inactiveServices = keys.join('\r');
  }
  displayClientUsers();
  updateClientStatusUi();
  syncRosterStatus();
}

function handleServiceStatus(cu, status) {
  const key = serviceKeyFor(cu);
  if (!currentChild?.id || !key || statusChangeBlockedByEdits()) return;
  const service = (cu.method || cu.methodAbbr || 'this service').trim();
  const who = (cu.user || '').trim();
  const childName = `${currentChild.firstName || ''} ${currentChild.lastName || ''}`.trim();
  let message;
  if (status === 'Active') {
    message = `Reactivate ${service}${who ? ` (${who})` : ''} for ${childName}? ${who || 'The interventionist'} will see this child again.`;
  } else if (isAppAdmin()) {
    message = `Mark ${service}${who ? ` (${who})` : ''} inactive for ${childName}? ${who || 'The interventionist'} will no longer see this child. Their session notes are kept.`;
  } else {
    message = `Mark your ${service} service inactive for ${childName}? This child will leave your list and only an admin can undo it. Your session notes are kept.`;
  }
  showConfirmModal(message, () => sendStatusChange({ mode: 'service', serviceKey: key, status }),
    status === 'Active' ? 'Reactivate' : 'Mark Inactive');
}

function handleClientStatus() {
  if (!currentChild?.id || !isAppAdmin() || statusChangeBlockedByEdits()) return;
  const childName = `${currentChild.firstName || ''} ${currentChild.lastName || ''}`.trim();
  const reactivate = isChildInactive();
  const message = reactivate
    ? `Reactivate ${childName}? Interventionists with an active service will see this child again.`
    : `Mark ${childName} inactive? Only admins will see this child. Nothing is deleted - session notes are kept.`;
  showConfirmModal(message, () => sendStatusChange({ mode: 'client', status: reactivate ? 'Active' : 'Inactive' }),
    reactivate ? 'Reactivate' : 'Mark Inactive');
}

// Called by Client: Set Status with { ok, clientId, visible, message }
function clientStatusUpdated(result) {
  let r = result;
  if (typeof r === 'string') {
    try { r = JSON.parse(r); } catch (e) { r = null; }
  }
  // A reactivate from the Reinstate Clients page stays on that page.
  if (reinstateState.statusChangePending) {
    reinstateState.statusChangePending = false;
    reinstateDone(r);
    return;
  }
  if (!r || r.ok !== true) {
    showModal(r?.message || 'The status could not be changed.');
    return;
  }
  if (r.visible === true) {
    // Reload through Manage: Client so the page shows only what this account may see
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'selectClient', id: r.clientId }));
    if (r.message) showModal(r.message);
    return;
  }
  // The caller just took themselves off this child
  currentChild = null;
  document.getElementById('mainContent').style.display = 'none';
  document.getElementById('savebar').style.display = 'none';
  window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'loadDashboard' }));
  showModal(r.message || 'Done. This child is no longer on your list. Your session notes are kept.');
}

// ===== Reinstate Clients (11/4/26) =====
// Admins only: lists inactive clients (Client::status) and deleted clients
// (DeletedClient) and brings them back. Inactive goes through Client: Set Status;
// deleted goes through Manage: Reinstate Clients, which checks admin again.
const reinstateState = {
  tab: 'inactive',
  inactive: [],
  deleted: [],
  rosterStale: false,
  statusChangePending: false,
  wired: false
};

function loadReinstateList() {
  wireReinstatePage();
  if (!window.FileMaker) {
    console.log('FileMaker not available - load reinstate list');
    renderReinstateList();
    return;
  }
  document.getElementById('reinstateList').innerHTML = '<div class="empty-state"><p>Loading…</p></div>';
  window.FileMaker.PerformScript('Manage: Reinstate Clients', JSON.stringify({ mode: 'load' }));
}

// Called by Manage: Reinstate Clients with { inactive, deleted }
function reinstateLoaded(data) {
  let d = data;
  if (typeof d === 'string') {
    try { d = JSON.parse(d); } catch (e) { d = {}; }
  }
  reinstateState.inactive = Array.isArray(d?.inactive) ? d.inactive : [];
  reinstateState.deleted = Array.isArray(d?.deleted) ? d.deleted : [];
  renderReinstateList();
}

// Called with { ok, message } after a reinstate, by either script.
function reinstateDone(result) {
  let r = result;
  if (typeof r === 'string') {
    try { r = JSON.parse(r); } catch (e) { r = null; }
  }
  if (r && r.ok === true) reinstateState.rosterStale = true;
  if (r?.message) {
    showModal(r.message);
  } else if (!r || r.ok !== true) {
    showModal('The client could not be reinstated.');
  }
  // Only a success reloads: a refusal must not ask FileMaker again, or it would loop.
  if (r && r.ok === true) loadReinstateList();
  else renderReinstateList();
}

function wireReinstatePage() {
  if (reinstateState.wired) return;
  reinstateState.wired = true;
  document.querySelectorAll('.reinstate-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      reinstateState.tab = tab.dataset.tab;
      renderReinstateList();
    });
  });
  document.getElementById('reinstateFilterInput').addEventListener('input', renderReinstateList);
  document.getElementById('reinstateList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-reinstate-action]');
    if (!btn) return;
    const list = reinstateState.tab === 'deleted' ? reinstateState.deleted : reinstateState.inactive;
    const row = list.find(c => c.id === btn.dataset.id);
    if (!row) return;
    if (btn.dataset.reinstateAction === 'open') {
      window.FileMaker?.PerformScript('Manage: Client', JSON.stringify({ mode: 'selectClient', id: row.id }));
    } else if (reinstateState.tab === 'deleted') {
      confirmReinstateDeleted(row);
    } else {
      confirmReinstateInactive(row);
    }
  });
}

function reinstateName(c) {
  return `${(c.firstName || '').trim()} ${(c.lastName || '').trim()}`.trim() || 'this client';
}

function confirmReinstateInactive(c) {
  const services = Number(c.inactiveServiceCount) || 0;
  const message = `Reinstate ${reinstateName(c)}?` + (services
    ? ` ${services} service${services === 1 ? ' stays' : 's stay'} inactive until reactivated on the client's page.`
    : ' Their interventionists will see them again.');
  showConfirmModal(message, () => {
    if (!window.FileMaker) return;
    reinstateState.statusChangePending = true;
    window.FileMaker.PerformScript('Client: Set Status', JSON.stringify({ mode: 'client', clientId: c.id, status: 'Active' }));
  }, 'Reinstate');
}

function confirmReinstateDeleted(c) {
  showConfirmModal(
    `Reinstate ${reinstateName(c)}? Only the name, IDs and service providers come back. Other details, such as date of birth, address and family members, were removed when the client was deleted.`,
    () => {
      if (!window.FileMaker) return;
      window.FileMaker.PerformScript('Manage: Reinstate Clients', JSON.stringify({ mode: 'restoreDeleted', deletedId: c.id }));
    },
    'Reinstate'
  );
}

// "10/22/2026 8:37:36 AM | someone@eiskids.com | Child marked Inactive" -> date and who
function reinstateInactiveDetail(c) {
  const [when, who] = String(c.lastChange || '').split(' | ');
  const date = (when || '').split(' ')[0];
  if (!date) return 'Inactive';
  return `Inactive since ${date}${who ? ` by ${who}` : ''}`;
}

function reinstateDeletedDetail(c) {
  const date = formatDisplayDate(c.deletedTS);
  return `Deleted ${date}${c.deletedBy ? ` by ${c.deletedBy}` : ''}`;
}

function renderReinstateList() {
  const isDeleted = reinstateState.tab === 'deleted';
  document.querySelectorAll('.reinstate-tab').forEach(tab => {
    const count = reinstateState[tab.dataset.tab].length;
    tab.textContent = `${tab.dataset.tab === 'deleted' ? 'Deleted' : 'Inactive'} (${count})`;
    tab.classList.toggle('active', tab.dataset.tab === reinstateState.tab);
  });
  document.getElementById('reinstateNote').textContent = isDeleted
    ? 'Clients created by hand in FileMaker are not listed here, because their deletion is not recorded.'
    : 'Inactive clients keep all their details and session notes.';

  const terms = document.getElementById('reinstateFilterInput').value.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (isDeleted ? reinstateState.deleted : reinstateState.inactive).filter(c => {
    const text = `${c.firstName || ''} ${c.lastName || ''} ${c.rClientId || ''} ${c.clientId || ''}`.toLowerCase();
    return terms.every(t => text.includes(t));
  });

  const list = document.getElementById('reinstateList');
  if (!rows.length) {
    const label = terms.length ? 'No matching clients' : `No ${isDeleted ? 'deleted' : 'inactive'} clients`;
    list.innerHTML = `<div class="empty-state"><p>${label}</p></div>`;
    return;
  }
  list.innerHTML = rows.map(c => {
    const id = escapeHtml(c.id);
    const services = Number(c.inactiveServiceCount) || 0;
    return `
      <div class="reinstate-item">
        <div class="account-item-info">
          <div class="account-item-name">${escapeHtml(reinstateName(c))}</div>
          <div class="account-item-username">${escapeHtml(isDeleted ? reinstateDeletedDetail(c) : reinstateInactiveDetail(c))}</div>
          ${!isDeleted && services ? `<span class="status-badge-inactive">${services} inactive service${services === 1 ? '' : 's'}</span>` : ''}
        </div>
        <div class="reinstate-item-actions">
          ${isDeleted ? '' : `<button type="button" class="btn btn-secondary" data-reinstate-action="open" data-id="${id}">Open</button>`}
          <button type="button" class="btn btn-primary" data-reinstate-action="reinstate" data-id="${id}">Reinstate</button>
        </div>
      </div>`;
  }).join('');
}

// Prefer the supervisor list FileMaker sends; fall back to the loaded accounts
// for an older script that doesn't send one.
function supervisorSource() {
  return accountSupervisors.length ? accountSupervisors : allAccounts;
}

function isAccountsAdmin() {
  return !accountsMe || accountsMe.isAdmin === true;
}

// Non-admins can only change name, phone and credentials (10/2/26). Manage:
// UserAccount keeps the stored values for everything else, so lock those
// controls here to match, and hide New User / Delete User.
function applyAccountPermissions() {
  const isAdmin = isAccountsAdmin();
  ['accountUsername', 'accountStaffId', 'accountPayrollId', 'cotaSupervisorSelect',
   'cfSupervisorSelect', 'accountOfflineToggle', 'accountOfflinePassword'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = !isAdmin;
  });
  document.querySelectorAll('#accountRoleDropdown input[type="checkbox"]').forEach(cb => { cb.disabled = !isAdmin; });
  const roleSelect = document.getElementById('accountRoleSelect');
  if (roleSelect) {
    roleSelect.classList.toggle('is-disabled', !isAdmin);
    if (!isAdmin) roleSelect.classList.remove('open');
  }
  const accountsPage = document.getElementById('accountsPage');
  if (accountsPage && accountsPage.style.display !== 'none') {
    document.getElementById('clearBtn').style.display = isAdmin ? '' : 'none';
  }
  const deleteAccountBtn = document.getElementById('deleteAccountBtn');
  if (deleteAccountBtn && !isAdmin) deleteAccountBtn.style.display = 'none';
}

function updateSupervisorFields(account) {
  const roles = getRoles();

  const cotaGroup = document.getElementById('cotaSupervisorGroup');
  const cfGroup = document.getElementById('cfSupervisorGroup');
  const cotaSelect = document.getElementById('cotaSupervisorSelect');
  const cfSelect = document.getElementById('cfSupervisorSelect');

  // COTA Supervisor field
  const hasCOTA = roles.includes('COTA');
  cotaGroup.style.display = hasCOTA ? '' : 'none';
  if (hasCOTA) {
    const supervisors = supervisorSource().filter(a => {
      const r = Array.isArray(a.role) ? a.role : (a.role ? [a.role] : []);
      // 12/7/26 HS 128301: skip Inactive supervisors unless this account already has one.
      return r.includes('COTA Supervisor') &&
        (String(a.status || '').toLowerCase() !== 'inactive' || (a.__ID || a.id) === (account?.cotaSupervisorId || ''));
    });
    const currentVal = account?.cotaSupervisorId || '';
    cotaSelect.innerHTML = '<option value="">Select COTA Supervisor…</option>' +
      supervisors.map(s => `<option value="${s.__ID || s.id}">${s.firstName} ${s.lastName}</option>`).join('');
    cotaSelect.value = currentVal;
  } else {
    // Not COTA: empty the hidden select so the previous account's supervisor
    // can never ride along on this one.
    cotaSelect.innerHTML = '<option value="">Select COTA Supervisor…</option>';
    cotaSelect.value = '';
  }

  // CF Supervisor field
  const hasCF = roles.includes('CF');
  cfGroup.style.display = hasCF ? '' : 'none';
  if (hasCF) {
    const supervisors = supervisorSource().filter(a => {
      const r = Array.isArray(a.role) ? a.role : (a.role ? [a.role] : []);
      // 12/7/26 HS 128301: skip Inactive supervisors unless this account already has one.
      return r.includes('CF Supervisor') &&
        (String(a.status || '').toLowerCase() !== 'inactive' || (a.__ID || a.id) === (account?.cfSupervisorId || ''));
    });
    const currentVal = account?.cfSupervisorId || '';
    cfSelect.innerHTML = '<option value="">Select CF Supervisor…</option>' +
      supervisors.map(s => `<option value="${s.__ID || s.id}">${s.firstName} ${s.lastName}</option>`).join('');
    cfSelect.value = currentVal;
  } else {
    cfSelect.innerHTML = '<option value="">Select CF Supervisor…</option>';
    cfSelect.value = '';
  }
}

// Initialize accounts page event listeners
function initAccountsPage() {
  const accountUsername = document.getElementById('accountUsername');
  const accountFirstName = document.getElementById('accountFirstName');
  const accountLastName = document.getElementById('accountLastName');
  const accountStatus = document.getElementById('accountStatus');
  const accountStaffId = document.getElementById('accountStaffId');
  const accountPhone = document.getElementById('accountPhone');

  document.getElementById('deleteAccountBtn').addEventListener('click', handleDeleteAccount);

  // "All Accounts" card back button — always closes the detail panel and returns
  // to the list. Account-to-account back navigation is handled by the header
  // back button instead.
  document.getElementById('backToAccountsListBtn').addEventListener('click', () => {
    previousAccount = null; // discard account history when going to list
    const detailsCard = document.querySelector('#accountsPage .details-card');
    if (detailsCard) detailsCard.style.display = 'none';
    currentAccount = null;
    document.getElementById('savebar').style.display = 'none';
  });

  accountUsername.addEventListener('input', checkAccountForChanges);
  accountFirstName.addEventListener('input', checkAccountForChanges);
  accountLastName.addEventListener('input', checkAccountForChanges);
  accountStatus.addEventListener('change', checkAccountForChanges);
  accountStaffId.addEventListener('input', checkAccountForChanges);
  accountPhone.addEventListener('input', checkAccountForChanges);
  document.getElementById('accountPayrollId').addEventListener('input', checkAccountForChanges);
  document.getElementById('accountCredentials').addEventListener('input', checkAccountForChanges);
  document.getElementById('cotaSupervisorSelect').addEventListener('change', checkAccountForChanges);
  document.getElementById('cfSupervisorSelect').addEventListener('change', checkAccountForChanges);
  document.getElementById('accountOfflinePassword').addEventListener('input', checkAccountForChanges);

  // Offline account toggle - show/hide the offline password field
  document.getElementById('accountOfflineToggle').addEventListener('change', (e) => {
    document.getElementById('accountOfflinePasswordGroup').style.display = e.target.checked ? '' : 'none';
    checkAccountForChanges();
  });

  // Offline password show/mask toggle
  document.getElementById('accountOfflinePasswordToggle').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const input = document.getElementById('accountOfflinePassword');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.classList.toggle('showing', !showing);
    btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });

  // Role multi-select: toggle dropdown on control click
  const roleSelect = document.getElementById('accountRoleSelect');
  const roleControl = document.getElementById('accountRoleControl');
  roleControl.addEventListener('click', () => {
    if (!isAccountsAdmin()) return;
    roleSelect.classList.toggle('open');
  });

  // Update pills and trigger change check when a checkbox changes
  document.querySelectorAll('#accountRoleDropdown input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', () => {
      updateRolePills();
      updateSupervisorFields(currentAccount);
      checkAccountForChanges();
    });
  });

  // Close dropdown when clicking outside
  document.addEventListener('click', (e) => {
    if (!roleSelect.contains(e.target)) {
      roleSelect.classList.remove('open');
    }
  });
}

// Re-mask the offline password field and reset its toggle button
function resetOfflinePasswordVisibility() {
  document.getElementById('accountOfflinePassword').type = 'password';
  const btn = document.getElementById('accountOfflinePasswordToggle');
  btn.classList.remove('showing');
  btn.setAttribute('aria-label', 'Show password');
}

// Load all accounts from FileMaker
function loadAccounts() {
  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: UserAccount', JSON.stringify({ mode: 'getAll' }));
  } else {
    console.log('FileMaker not available - loading sample accounts');
    renderAccounts([
      { id: '1', username: 'jsmith', firstName: 'Jane', lastName: 'Smith', role: 'Admin', status: 'Active' },
      { id: '2', username: 'tdoe', firstName: 'Tom', lastName: 'Doe', role: 'Therapist', status: 'Active' },
      { id: '3', username: 'mwilson', firstName: 'Mary', lastName: 'Wilson', role: 'ServiceCoordinator', status: 'Inactive' }
    ]);
  }
}

// Render the accounts list - called from FileMaker or locally
function renderAccounts(data) {
  console.log('renderAccounts called with data:', data);
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (e) {
      console.error('Failed to parse accounts data:', e);
      return;
    }
  }

  console.log('renderAccounts received:', JSON.stringify(data));

  let accounts = data;
  if (data && data.value && Array.isArray(data.value)) {
    accounts = data.value;
  }
  // Only the FileMaker response carries these; a local re-render passes the
  // bare array and keeps what we already have.
  if (data && data.me) accountsMe = data.me;
  updateExportBtn();
  if (data && Array.isArray(data.supervisors)) accountSupervisors = data.supervisors;
  applyAccountPermissions();
  if (!Array.isArray(accounts)) {
    accounts = [];
  }

  console.log('Processing accounts array with length:', accounts.length);

  const accountsList = document.getElementById('accountsList');

  if (accounts.length === 0) {
    accountsList.innerHTML = `
      <div class="empty-state">
        <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
          <circle cx="24" cy="16" r="8" stroke="currentColor" stroke-width="2"/>
          <path d="M8 40C8 32 14 28 24 28C34 28 40 32 40 40" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <p>No user accounts found</p>
      </div>
    `;
    return;
  }

  let html = '';
  accounts.forEach((account, index) => {
    const accountId = account.id || account.__ID;
    const initials = ((account.firstName || '')[0] || '') + ((account.lastName || '')[0] || '');
    const status = (account.status || 'Active').trim();
    const statusClass = status === 'Active' ? 'status-badge-active' : 'status-badge-inactive';
    const roleLabel = account.role === 'ServiceCoordinator' ? 'Service Coordinator' : (account.role || '');
    html += `
      <div class="account-item" data-account-index="${index}">
        <div class="account-item-avatar">${initials.toUpperCase()}</div>
        <div class="account-item-info">
          <div class="account-item-name">${account.firstName || ''} ${account.lastName || ''}</div>
          <div class="account-item-username">${account.username || ''}</div>
          ${roleLabel ? `<span class="role-badge">${roleLabel}</span>` : ''}
        </div>
        <div class="account-item-badges">
          ${status ? `<span class="${statusClass}">${status}</span>` : ''}
        </div>
      </div>
    `;
  });

  allAccounts = accounts;

  accountsList.innerHTML = html;

  // Attach click listeners after rendering
  const renderedItems = accountsList.querySelectorAll('.account-item[data-account-index]');
  console.log('Found rendered items:', renderedItems.length);
  renderedItems.forEach(item => {
    item.addEventListener('click', () => {
      console.log('Account item clicked, item:', item);
      console.log('item.dataset:', item.dataset);
      const idx = Number(item.dataset.accountIndex);
      console.log('Index value:', idx, 'isNaN:', Number.isNaN(idx));
      if (!Number.isNaN(idx)) {
        console.log('Loading account details for index:', idx, 'account:', accounts[idx]);
        loadAccountDetails(accounts[idx]);
      }
    });
  });

  // Wire up filter input
  const filterInput = document.getElementById('accountFilterInput');
  if (filterInput) {
    filterInput.value = '';
    filterInput.oninput = () => {
      const q = filterInput.value.toLowerCase();
      accountsList.querySelectorAll('.account-item').forEach(el => {
        const text = el.textContent.toLowerCase();
        el.style.display = text.includes(q) ? '' : 'none';
      });
    };
  }
}

// Called by FileMaker when returning full account details
function renderAccountDetails(data) {
  console.log('renderAccountDetails called with:', data);
  
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (e) {
      console.error('Failed to parse account details:', e);
      return;
    }
  }
  
  // Handle wrapped response
  if (data && data.value) {
    data = data.value;
  }
  
  if (!data) {
    console.log('No data received, returning');
    return;
  }
  
  // Populate form without calling FileMaker again
  _populateAccountForm(data);
}

// Internal function to populate the account form (doesn't call FileMaker)
function _populateAccountForm(account) {
  console.log('_populateAccountForm called with:', account);
  if (!account) {
    console.log('Account is null/undefined, returning');
    return;
  }

  currentAccount = { id: account.id || account.__ID, ...account };
  console.log('currentAccount set to:', currentAccount);

  document.getElementById('accountUsername').value = account.username || '';
  document.getElementById('accountFirstName').value = account.firstName || '';
  document.getElementById('accountLastName').value = account.lastName || '';
  setRoles(account.role);
  updateSupervisorFields(account);
  document.getElementById('accountStatus').value = account.status || 'Active';
  document.getElementById('accountStaffId').value = account.staffId || '';
  document.getElementById('accountPayrollId').value = account.payrollId || '';
  document.getElementById('accountPhone').value = account.phone || '';
  document.getElementById('accountCredentials').value = account.credentials || '';
  const isOffline = Number(account.isOfflineAccount) === 1 || account.isOfflineAccount === true;
  document.getElementById('accountOfflineToggle').checked = isOffline;
  document.getElementById('accountOfflinePassword').value = account.offlinePassword || '';
  document.getElementById('accountOfflinePasswordGroup').style.display = isOffline ? '' : 'none';
  resetOfflinePasswordVisibility();

  console.log('Form fields populated');

  // Show delete button only for existing accounts
  const deleteAccountBtn = document.getElementById('deleteAccountBtn');
  if (deleteAccountBtn) deleteAccountBtn.style.display = currentAccount.id ? '' : 'none';
  applyAccountPermissions();

  // Hide the badge when viewing an existing account
  const badge = document.getElementById('accountStatusBadge');
  if (badge) badge.style.display = 'none';

  const detailsCard = document.querySelector('#accountsPage .details-card');
  console.log('detailsCard element:', detailsCard);
  if (detailsCard) {
    console.log('Showing details card');
    console.log('Before: detailsCard.style.display =', detailsCard.style.display);
    console.log('Before: computed style =', window.getComputedStyle(detailsCard).display);
    detailsCard.style.display = '';
    console.log('After: detailsCard.style.display =', detailsCard.style.display);
    console.log('After: computed style =', window.getComputedStyle(detailsCard).display);
  }
  
  // Also check main-content
  const mainContent = document.querySelector('#accountsPage .main-content');
  console.log('mainContent element:', mainContent);
  if (mainContent) {
    console.log('mainContent computed style:', window.getComputedStyle(mainContent).display);
  }

  checkAccountForChanges();
}

// Load a specific account into the form
function loadAccountDetails(account) {
  console.log('loadAccountDetails called with:', account);
  if (!account) {
    console.log('Account is null/undefined, returning');
    return;
  }

  // Track record-to-record navigation so Back can restore the previous account
  const incomingId = account.id || account.__ID;
  if (currentAccount && (currentAccount.id || currentAccount.__ID) !== incomingId) {
    previousAccount = { ...currentAccount };
  }

  // Populate form first with available data
  _populateAccountForm(account);

  // Call FileMaker script to handle account selection and fetch full details
  if (window.FileMaker) {
    console.log('Calling FileMaker script for account selection');
    const accountId = account.id || account.__ID;
    window.FileMaker.PerformScript('Manage: UserAccount', JSON.stringify({ 
      mode: 'get', 
      id: accountId 
    }));
  }
}

// Check for unsaved changes in the account form
function checkAccountForChanges() {
  const username = document.getElementById('accountUsername').value.trim();
  const firstName = document.getElementById('accountFirstName').value.trim();
  const lastName = document.getElementById('accountLastName').value.trim();
  const role = getRoles();
  const status = document.getElementById('accountStatus').value;
  const staffId = document.getElementById('accountStaffId').value.trim();
  const payrollId = document.getElementById('accountPayrollId').value.trim();
  const phone = document.getElementById('accountPhone').value.trim();
  const credentials = document.getElementById('accountCredentials').value.trim();
  const cotaSupervisorId = supervisorValueFor('COTA', 'cotaSupervisorSelect');
  const cfSupervisorId = supervisorValueFor('CF', 'cfSupervisorSelect');
  const isOfflineAccount = document.getElementById('accountOfflineToggle').checked;
  const offlinePassword = document.getElementById('accountOfflinePassword').value;

  const hasData = username || firstName || lastName || role.length > 0;
  const savedRoles = Array.isArray(currentAccount?.role) ? currentAccount.role : (currentAccount?.role ? [currentAccount.role] : []);
  const rolesChanged = role.length !== savedRoles.length || role.some(r => !savedRoles.includes(r));
  const hasChanges = currentAccount
    ? (username !== (currentAccount.username || '') ||
       firstName !== (currentAccount.firstName || '') ||
       lastName !== (currentAccount.lastName || '') ||
       rolesChanged ||
       status !== (currentAccount.status || 'Active') ||
       staffId !== (currentAccount.staffId || '') ||
       payrollId !== (currentAccount.payrollId || '') ||
       phone !== (currentAccount.phone || '') ||
       credentials !== (currentAccount.credentials || '') ||
       cotaSupervisorId !== (currentAccount.cotaSupervisorId || '') ||
       cfSupervisorId !== (currentAccount.cfSupervisorId || '') ||
       isOfflineAccount !== (Number(currentAccount.isOfflineAccount) === 1 || currentAccount.isOfflineAccount === true) ||
       offlinePassword !== (currentAccount.offlinePassword || ''))
    : hasData;

  if (hasChanges) {
    const savebar = document.getElementById('savebar');
    const saveBtn = document.getElementById('saveBtn');
    savebar.style.display = '';
    saveBtn.style.background = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
    saveBtn.style.boxShadow = '0 2px 8px rgba(16, 185, 129, 0.3)';
    const textNode = saveBtn.childNodes[2];
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      textNode.textContent = currentAccount ? ' Save Account' : ' Save New Account';
    }
    saveBtn.onclick = handleAccountSave;
  } else {
    document.getElementById('savebar').style.display = 'none';
  }
}

// Reset the account form to New Account state
function handleNewAccount() {
  if (!isAccountsAdmin()) return;
  currentAccount = null;
  document.getElementById('accountUsername').value = '';
  document.getElementById('accountFirstName').value = '';
  document.getElementById('accountLastName').value = '';
  clearRoles();
  updateSupervisorFields(null);
  document.getElementById('accountStatus').value = 'Active';
  document.getElementById('accountStaffId').value = '';
  document.getElementById('accountPayrollId').value = '';
  document.getElementById('accountPhone').value = '';
  document.getElementById('accountCredentials').value = '';
  document.getElementById('accountOfflineToggle').checked = false;
  document.getElementById('accountOfflinePassword').value = '';
  document.getElementById('accountOfflinePasswordGroup').style.display = 'none';
  resetOfflinePasswordVisibility();
  document.getElementById('savebar').style.display = 'none';

  const badge = document.getElementById('accountStatusBadge');
  if (badge) {
    badge.textContent = 'New Account';
    badge.style.background = '#e0f2fe';
    badge.style.color = '#0369a1';
    badge.style.display = '';
  }

  const detailsCard = document.querySelector('#accountsPage .details-card');
  if (detailsCard) detailsCard.style.display = '';
}

// Save account to FileMaker
function handleAccountSave() {
  const username = document.getElementById('accountUsername').value.trim();
  const firstName = document.getElementById('accountFirstName').value.trim();
  const lastName = document.getElementById('accountLastName').value.trim();
  const role = getRoles();
  const status = document.getElementById('accountStatus').value;
  const staffId = document.getElementById('accountStaffId').value.trim();
  const payrollId = document.getElementById('accountPayrollId').value.trim();
  const phone = document.getElementById('accountPhone').value.trim();
  const credentials = document.getElementById('accountCredentials').value.trim();
  const cotaSupervisorId = supervisorValueFor('COTA', 'cotaSupervisorSelect');
  const cfSupervisorId = supervisorValueFor('CF', 'cfSupervisorSelect');
  const isOfflineAccount = document.getElementById('accountOfflineToggle').checked;
  const offlinePassword = document.getElementById('accountOfflinePassword').value;

  if (!username || !firstName || !lastName) {
    showModal('Please enter a username, first name, and last name');
    return;
  }

  const existingId = currentAccount?.id || null;
  const payload = {
    mode: 'save',
    id: existingId,
    username,
    firstName,
    lastName,
    role,
    status,
    staffId,
    payrollId,
    phone,
    credentials,
    cotaSupervisorId,
    cfSupervisorId,
    isOfflineAccount,
    offlinePassword,
    ...(existingId == null && { newId: generateUUID() })
  };

  if (window.FileMaker) {
    window.FileMaker.PerformScript('Manage: UserAccount', JSON.stringify(payload));
  }

  if (currentAccount) {
    Object.assign(currentAccount, { username, firstName, lastName, role, status, staffId, payrollId, phone, credentials, cotaSupervisorId, cfSupervisorId, isOfflineAccount, offlinePassword });
    // Also update the entry in allAccounts so navigating away and back reflects the saved data
    const idx = allAccounts.findIndex(a => (a.id || a.__ID) === currentAccount.id);
    if (idx !== -1) Object.assign(allAccounts[idx], { username, firstName, lastName, role, status, staffId, payrollId, phone, credentials, cotaSupervisorId, cfSupervisorId, isOfflineAccount, offlinePassword });
  } else {
    // New account — append to list
    const newAccount = { id: null, username, firstName, lastName, role, status, staffId, payrollId, phone, credentials, cotaSupervisorId, cfSupervisorId, isOfflineAccount, offlinePassword };
    allAccounts.push(newAccount);
    currentAccount = newAccount;
    renderAccounts(allAccounts);
  }

  // Update the matching list item in place (for existing accounts)
  if (currentAccount && currentAccount.id !== null) {
    const list = document.getElementById('accountsList');
    if (list) {
      list.querySelectorAll('.account-item').forEach(el => {
        const usernameEl = el.querySelector('.account-item-username');
        if (usernameEl && usernameEl.textContent.trim() === payload.username) {
          const nameEl = el.querySelector('.account-item-name');
          if (nameEl) nameEl.textContent = `${firstName} ${lastName}`;
          usernameEl.textContent = username;
          const roleLabel = role === 'ServiceCoordinator' ? 'Service Coordinator' : role;
          const badgesEl = el.querySelector('.account-item-badges');
          if (badgesEl) {
            badgesEl.innerHTML = `
              ${roleLabel ? `<span class="role-badge">${roleLabel}</span>` : ''}
              ${status ? `<span class="${status === 'Active' ? 'status-badge-active' : 'status-badge-inactive'}">${status}</span>` : ''}
            `;
          }
        }
      });
    }
  }

  checkAccountForChanges();

  if (!window.FileMaker) {
    showModal('Account saved successfully');
  }
}

// Cancel client edits — restore inputs from currentChild
function handleCancelClient() {
  if (currentChild) {
    document.getElementById('firstName').value = currentChild.firstName || '';
    document.getElementById('lastName').value = currentChild.lastName || '';
    document.getElementById('clientId').value = currentChild.clientId || '';
    document.getElementById('county').value = currentChild.county || '';
    setServiceCoordinatorValues(
      currentChild.serviceCoordinatorFirstName,
      currentChild.serviceCoordinatorLastName,
      currentChild.serviceCoordinator || ''
    );
    document.getElementById('ifspStartDate').value = currentChild.ifspStartDate || '';
    document.getElementById('language').value = currentChild.language || '';
    document.getElementById('addrStreet').value = currentChild.addrStreet || '';
    document.getElementById('addrStreet2').value = currentChild.addrStreet2 || '';
    document.getElementById('addrCity').value = currentChild.addrCity || '';
    document.getElementById('addrState').value = currentChild.addrState || '';
    document.getElementById('addrZip').value = currentChild.addrZip || '';
    document.getElementById('interventionistNotes').value = currentChild.interventionistNotes || '';
    currentReminders = [...(currentChild.reminders || [])];
    displayReminders();
    currentGoals = [...(currentChild.goals || [])];
    displayGoals();
    currentFamilyMembers = JSON.parse(JSON.stringify(currentChild.familyMembers || []));
    displayFamilyMembers();
    currentClientUsers = JSON.parse(JSON.stringify(currentChild.clientUser || []));
    displayClientUsers();
  }
  checkForChanges();
}

// Put the open form back to its saved values after the user chooses Discard Changes
function discardUnsavedChanges() {
  if (document.getElementById('saveBtn').onclick === handleAccountSave) {
    if (currentAccount) {
      _populateAccountForm(currentAccount);
    } else {
      document.querySelector('#accountsPage .details-card').style.display = 'none';
    }
  } else if (currentChild) {
    handleCancelClient();
  } else {
    document.getElementById('mainContent').style.display = 'none';
  }
  document.getElementById('savebar').style.display = 'none';
}

// Cancel account edits — restore inputs from currentAccount
function handleCancelAccount() {
  if (currentAccount) {
    document.getElementById('accountUsername').value = currentAccount.username || '';
    document.getElementById('accountFirstName').value = currentAccount.firstName || '';
    document.getElementById('accountLastName').value = currentAccount.lastName || '';
    setRoles(currentAccount.role);
    updateSupervisorFields(currentAccount);
    document.getElementById('accountStatus').value = currentAccount.status || 'Active';
    document.getElementById('accountStaffId').value = currentAccount.staffId || '';
    document.getElementById('accountPayrollId').value = currentAccount.payrollId || '';
    document.getElementById('accountPhone').value = currentAccount.phone || '';
    document.getElementById('accountCredentials').value = currentAccount.credentials || '';
  }
  checkAccountForChanges();
}

// Show a confirm modal; calls onConfirm() if user clicks the OK button
// (labelled Delete unless okLabel says otherwise)
function showConfirmModal(message, onConfirm, okLabel = 'Delete') {
  const modal = document.getElementById('confirmModal');
  document.getElementById('confirmModalMessage').textContent = message;
  modal.style.display = 'flex';

  const okBtn = document.getElementById('confirmModalOkBtn');
  const cancelBtn = document.getElementById('confirmModalCancelBtn');
  okBtn.textContent = okLabel;

  function close() {
    modal.style.display = 'none';
    okBtn.removeEventListener('click', handleOk);
    cancelBtn.removeEventListener('click', close);
    modal.removeEventListener('click', handleBackdrop);
  }
  function handleOk() { close(); onConfirm(); }
  function handleBackdrop(e) { if (e.target === modal) close(); }

  okBtn.addEventListener('click', handleOk);
  cancelBtn.addEventListener('click', close);
  modal.addEventListener('click', handleBackdrop);
}

// Delete current client - admins only, and only with no session notes (10/7/26).
// Manage: Client checks both again before deleting.
function handleDeleteClient() {
  if (!currentChild?.id || !isAppAdmin() || sessionNotes.length > 0) return;
  showConfirmModal(
    `Delete ${currentChild.firstName} ${currentChild.lastName}? This cannot be undone.`,
    () => {
      if (window.FileMaker) {
        window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'delete', id: currentChild.id }));
      } else {
        console.log('FileMaker not available - deleting client:', currentChild.id);
      }
      currentChild = null;
      document.getElementById('mainContent').style.display = 'none';
      document.getElementById('savebar').style.display = 'none';
      switchPage('dashboard');
    }
  );
}

// Delete current user account
function handleDeleteAccount() {
  if (!currentAccount?.id) return;
  showConfirmModal(
    `Delete ${currentAccount.firstName} ${currentAccount.lastName}? This cannot be undone.`,
    () => {
      if (window.FileMaker) {
        window.FileMaker.PerformScript('Manage: UserAccount', JSON.stringify({ mode: 'delete', id: currentAccount.id }));
      } else {
        console.log('FileMaker not available - deleting account:', currentAccount.id);
      }
      // Remove from local array and re-render list
      allAccounts = allAccounts.filter(a => (a.id || a.__ID) !== currentAccount.id);
      renderAccounts(allAccounts);
      // Hide the details panel and savebar, clear state
      const detailsCard = document.querySelector('#accountsPage .details-card');
      if (detailsCard) detailsCard.style.display = 'none';
      document.getElementById('savebar').style.display = 'none';
      currentAccount = null;
    }
  );
}

// Load dashboard - called by FileMaker with recent notes data
// ===== DASHBOARD: SESSION NOTES (9/16/26) =====
// FileMaker's "Dashboard: Session Notes" script calls loadDashboardNotes() with
//   { notes: [...], queue: [...], cutoff: "YYYY-MM-DD", me: { id, isSupervisor, isAdmin } }
// notes  = last 7 days (12/16/26; was 30) plus anything not yet locked (record-level access decides
//          whose notes: own / team / everyone for admins)
// queue  = notes locked and waiting on THIS user's supervisor signature
const dashboardNotesState = { notes: [], queue: [], me: {}, filter: 'all', search: '' };

function noteCompletion(note) {
  const status = String(note.status || '').trim().toLowerCase();
  if (status === 'void') return 'void';
  if (status === 'final') return 'locked';
  return 'open';
}

function renderDashboardNoteCard(note, { showSupervisorBadge = true } = {}) {
  const clientName = escapeHtml(`${note.clientFirstName || ''} ${note.clientLastName || ''}`.trim() || 'Unnamed client');
  const providerName = escapeHtml(`${note.eIFirstName || ''} ${note.eILastName || ''}`.trim());
  // A FileMaker JSON error ("? * Line 1, Column 1, ...") saved into the field is not a credential
  const rawCredentials = String(note.eICredentials || '').trim();
  const credentialText = rawCredentials.startsWith('?') ? '' : escapeHtml(rawCredentials);
  const credentials = credentialText ? `${providerName ? ' &middot; ' : ''}${credentialText}` : '';
  const date = formatDisplayDate(note.date || '');
  const noteId = escapeHtml(note.id || '');
  const completion = noteCompletion(note);
  const sessionStatus = String(note.sessionStatus || '').trim();
  const revision = Number(note.revisionNumber) || 0;
  const awaitingSupervisor = String(note.awaitingSupervisor) === '1';

  const completionBadge = completion === 'locked'
    ? '<span class="note-status note-status--final">Locked</span>'
    : completion === 'void'
      ? '<span class="note-status note-status--void">Void</span>'
      : '<span class="note-status note-status--draft">Not completed</span>';

  return `
    <div class="note-item dashboard-note-item${completion === 'void' ? ' note-item--void' : ''}">
      <div class="note-header">
        <span class="dashboard-note-client">${clientName}</span>
        <span class="note-date">${date}</span>
      </div>
      <div class="dashboard-note-provider">${providerName || credentials ? providerName + credentials : '<em>No interventionist recorded</em>'}</div>
      <div class="dashboard-note-badges">
        ${sessionStatus ? `<span class="note-session-status">${escapeHtml(sessionStatus)}</span>` : ''}
        ${completionBadge}
        ${showSupervisorBadge && awaitingSupervisor ? '<span class="note-status note-status--supervisor">Awaiting supervisor</span>' : ''}
        ${revision ? `<span class="note-revision">Rev ${revision}</span>` : ''}
        ${emailBadgeHtml(note)}
      </div>
      <div class="dashboard-note-actions">
        <button class="btn-note-action" data-mode="viewClientDashboard" data-id="${noteId}">View Client</button>
        <button class="btn-note-action btn-note-action--secondary" data-mode="viewSessionNoteDashboard" data-id="${noteId}">View Session Note</button>
      </div>
    </div>`;
}

function renderDashboardNotes() {
  const { notes, queue, me, filter } = dashboardNotesState;
  const search = dashboardNotesState.search.trim().toLowerCase();

  // Supervisor queue
  const queueWrap = document.getElementById('supervisorQueue');
  const queueList = document.getElementById('supervisorQueueList');
  if (queueWrap && queueList) {
    queueWrap.hidden = !me.isSupervisor;
    const count = document.getElementById('supervisorQueueCount');
    if (count) count.textContent = queue.length ? `(${queue.length})` : '';
    queueList.innerHTML = queue.length
      ? queue.map(n => renderDashboardNoteCard(n, { showSupervisorBadge: false })).join('')
      : '<div class="dashboard-empty">Nothing is waiting for your signature.</div>';
  }

  const title = document.getElementById('recentNotesTitle');
  if (title) title.textContent = me.isAdmin ? 'All recent session notes' : 'Recent session notes';

  // Counts ignore the search box so the filter buttons always show the totals
  const counts = { all: notes.length, open: 0, locked: 0 };
  notes.forEach(n => {
    const c = noteCompletion(n);
    if (c === 'open') counts.open += 1;
    if (c === 'locked') counts.locked += 1;
  });
  document.querySelectorAll('.dashboard-count[data-count]').forEach(el => {
    el.textContent = counts[el.dataset.count] ? `(${counts[el.dataset.count]})` : '';
  });
  document.querySelectorAll('.note-filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });

  const visible = notes.filter(n => {
    if (filter !== 'all' && noteCompletion(n) !== filter) return false;
    if (!search) return true;
    const hay = `${n.clientFirstName || ''} ${n.clientLastName || ''} ${n.eIFirstName || ''} ${n.eILastName || ''}`.toLowerCase();
    return hay.includes(search);
  });

  const list = document.getElementById('dashboardNotesList');
  if (!list) return;
  list.innerHTML = visible.length
    ? visible.map(n => renderDashboardNoteCard(n)).join('')
    : `<div class="empty-state">
        <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
          <rect x="10" y="8" width="28" height="32" rx="2" stroke="currentColor" stroke-width="2"/>
          <line x1="16" y1="16" x2="32" y2="16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="16" y1="22" x2="28" y2="22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <p>${notes.length ? 'No session notes match' : 'No recent session notes'}</p>
      </div>`;
}

let dashboardRefreshTimer = null;
function endDashboardRefresh() {
  clearTimeout(dashboardRefreshTimer);
  const btn = document.getElementById('dashboardNotesRefreshBtn');
  if (btn) {
    btn.classList.remove('is-loading');
    btn.disabled = false;
  }
}

// Wired once - the lists are re-rendered many times
let dashboardNotesWired = false;
function wireDashboardNotes() {
  if (dashboardNotesWired) return;
  dashboardNotesWired = true;

  const card = document.querySelector('.dashboard-notes-card');
  if (card) {
    card.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-note-action');
      if (btn) {
        if (window.FileMaker) {
          window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: btn.dataset.mode, id: btn.dataset.id }));
        } else {
          console.log('FileMaker not available -', btn.dataset.mode, btn.dataset.id);
        }
        return;
      }
      const filterBtn = e.target.closest('.note-filter-btn');
      if (filterBtn) {
        dashboardNotesState.filter = filterBtn.dataset.filter;
        renderDashboardNotes();
      }
    });
  }
  // Refresh: re-runs the same FileMaker script that fills this list when the
  // dashboard loads. Filter and search are kept - only the data is replaced.
  const refreshBtn = document.getElementById('dashboardNotesRefreshBtn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      if (refreshBtn.classList.contains('is-loading')) return;
      if (!window.FileMaker) {
        console.log('FileMaker not available - would run Dashboard: Session Notes');
        return;
      }
      refreshBtn.classList.add('is-loading');
      refreshBtn.disabled = true;
      // Never leave the button stuck if FileMaker does not answer
      clearTimeout(dashboardRefreshTimer);
      dashboardRefreshTimer = setTimeout(endDashboardRefresh, 15000);
      // Keep the range the user has loaded (since grows with Load older notes)
      window.FileMaker.PerformScript('Dashboard: Session Notes', JSON.stringify({ since: dashboardNotesState.since || '' }));
    });
  }

  const search = document.getElementById('dashboardNoteSearch');
  if (search) {
    search.addEventListener('input', () => {
      dashboardNotesState.search = search.value;
      renderDashboardNotes();
    });
  }
}

function loadDashboardNotes(payload) {
  let data = payload;
  if (typeof payload === 'string') {
    try {
      data = JSON.parse(payload);
    } catch (e) {
      console.error('loadDashboardNotes: failed to parse payload', e);
      return;
    }
  }
  data = data || {};
  wireDashboardNotes();

  const byDateDesc = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));
  dashboardNotesState.notes = (Array.isArray(data.notes) ? data.notes : []).slice().sort(byDateDesc);
  dashboardNotesState.queue = (Array.isArray(data.queue) ? data.queue : []).slice().sort(byDateDesc);
  dashboardNotesState.me = data.me || {};
  dashboardNotesState.since = data.since || '';
  dashboardNotesState.olderDate = data.olderDate || '';
  updateExportBtn();
  if (data.sqlError) console.error('loadDashboardNotes: FileMaker reported an SQL error building the note list');
  renderDashboardNotes();
  renderDashboardOlder();
  endDashboardRefresh();
}

// ===== LOAD OLDER NOTES (12/16/26) =====
// The dashboard now starts with the last 7 days. FileMaker sends since (the
// first date shown) and olderDate (the newest date before that with a note, or
// empty when there is nothing older). Load older notes asks for the notes before
// since; FileMaker answers through appendDashboardNotes().
let dashboardOlderTimer = null;

function endDashboardOlder() {
  clearTimeout(dashboardOlderTimer);
  const btn = document.getElementById('dashboardNotesOlderBtn');
  if (btn) {
    btn.disabled = false;
    btn.textContent = 'Load older notes';
  }
}

function renderDashboardOlder() {
  const hint = document.getElementById('dashboardNotesHint');
  if (hint && dashboardNotesState.since) {
    hint.textContent = `Showing notes since ${formatDisplayDate(dashboardNotesState.since)}, plus anything not yet completed. Search covers the notes shown.`;
  }
  const btn = document.getElementById('dashboardNotesOlderBtn');
  if (!btn) return;
  btn.hidden = !dashboardNotesState.olderDate;
  if (btn.dataset.wired) return;
  btn.dataset.wired = '1';
  btn.addEventListener('click', () => {
    if (btn.disabled || !dashboardNotesState.olderDate) return;
    if (!window.FileMaker) {
      console.log('FileMaker not available - would load notes older than', dashboardNotesState.since);
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Loading…';
    clearTimeout(dashboardOlderTimer);
    dashboardOlderTimer = setTimeout(endDashboardOlder, 30000);
    window.FileMaker.PerformScript('Dashboard: Session Notes', JSON.stringify({
      mode: 'older',
      before: dashboardNotesState.since,
      olderDate: dashboardNotesState.olderDate
    }));
  });
}

function appendDashboardNotes(payload) {
  let data = payload;
  if (typeof payload === 'string') {
    try {
      data = JSON.parse(payload);
    } catch (e) {
      console.error('appendDashboardNotes: failed to parse payload', e);
      endDashboardOlder();
      return;
    }
  }
  data = data || {};
  const have = new Set(dashboardNotesState.notes.map(n => n.id));
  const added = (Array.isArray(data.notes) ? data.notes : []).filter(n => !have.has(n.id));
  dashboardNotesState.notes = dashboardNotesState.notes.concat(added)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  if (data.since) dashboardNotesState.since = data.since;
  dashboardNotesState.olderDate = data.olderDate || '';
  if (data.sqlError) console.error('appendDashboardNotes: FileMaker reported an SQL error');
  renderDashboardNotes();
  renderDashboardOlder();
  endDashboardOlder();
}

// Older FileMaker scripts call loadDashboard() with a bare array of notes
function loadDashboard(data) {
  let notes = data;
  if (typeof data === 'string') {
    try { notes = JSON.parse(data); } catch (e) { notes = []; }
  }
  loadDashboardNotes({ notes: Array.isArray(notes) ? notes : [] });
  switchPage('dashboard');
}

// Load client list - alternative dashboard for roles that show a client roster
// assignments (optional, 10/12/26): ClientUser rows from ExecuteSQL as
// "client_Id<TAB>userFirstName<TAB>userLastName" lines, so the roster can be
// searched by interventionist as well as by client name.
const dashboardClientsState = { clients: [], search: '', wired: false };

function loadClientList(data, offline, assignments) {
  let clients = data;
  if (typeof data === 'string') {
    try {
      clients = JSON.parse(data);
    } catch (e) {
      console.error('loadClientList: failed to parse data', e);
      return;
    }
  }

  if (!Array.isArray(clients)) {
    console.error('loadClientList: expected an array of clients');
    return;
  }

  const offlineBadge = document.getElementById('offlineBadge');
  isOfflineMode = Number(offline) === 1;
  if (offlineBadge) offlineBadge.style.display = isOfflineMode ? '' : 'none';
  updateExportBtn();

  // client __ID -> interventionist names
  const byClient = {};
  String(assignments || '').split(/\r\n|\r|\n/).forEach(line => {
    const [clientId, first, last] = line.split('\t');
    const name = `${(first || '').trim()} ${(last || '').trim()}`.trim();
    if (!clientId || !name) return;
    const names = byClient[clientId] || (byClient[clientId] = []);
    if (!names.includes(name)) names.push(name);
  });

  dashboardClientsState.clients = [...clients].sort((a, b) => {
    const last = (a.lastName || '').trim().localeCompare((b.lastName || '').trim());
    if (last !== 0) return last;
    return (a.firstName || '').trim().localeCompare((b.firstName || '').trim());
  }).map(client => ({ ...client, interventionists: byClient[client.__ID] || [] }));

  wireDashboardClients();
  renderDashboardClients();
  switchPage('dashboard');
}

function wireDashboardClients() {
  if (dashboardClientsState.wired) return;
  const list = document.getElementById('dashboardClientsList');
  const search = document.getElementById('dashboardClientSearch');
  if (!list) return;
  dashboardClientsState.wired = true;

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('.client-list-item');
    if (!btn) return;
    if (window.FileMaker) {
      window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'selectClient', id: btn.dataset.id, rid: btn.dataset.rid }));
    }
  });

  if (search) {
    search.addEventListener('input', () => {
      dashboardClientsState.search = search.value;
      renderDashboardClients();
    });
  }
}

function renderDashboardClients() {
  const list = document.getElementById('dashboardClientsList');
  if (!list) return;

  const terms = dashboardClientsState.search.toLowerCase().split(/\s+/).filter(Boolean);
  const nameOf = c => `${(c.firstName || '').trim()} ${(c.lastName || '').trim()}`.toLowerCase();
  const matches = (text) => terms.every(t => text.includes(t));

  // Match on the client's name, or on any one interventionist's full name
  // (so "jane smith" finds Jane Smith's caseload, not clients named Jane).
  // Check the interventionists even when the client's own name matches, so a
  // child who shares a last name with the searched interventionist still
  // shows her under his name (e.g. "O'Connor, Chase" for Courtney O'Connor).
  const rows = [];
  dashboardClientsState.clients.forEach(client => {
    if (!terms.length) {
      rows.push({ client, matchedBy: [] });
      return;
    }
    const matchedBy = client.interventionists.filter(n => matches(n.toLowerCase()));
    if (matchedBy.length || matches(nameOf(client))) rows.push({ client, matchedBy });
  });

  if (rows.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <svg class="empty-icon" width="48" height="48" viewBox="0 0 48 48" fill="none">
          <circle cx="24" cy="18" r="8" stroke="currentColor" stroke-width="2"/>
          <path d="M8 42c0-8.837 7.163-14 16-14s16 5.163 16 14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <p>${terms.length ? 'No matching clients' : 'No clients found'}</p>
      </div>`;
    return;
  }

  list.innerHTML = `<div class="client-list-grid">${
    rows.map(({ client, matchedBy }) => {
      const lastName = escapeHtml((client.lastName || '').trim());
      const firstName = escapeHtml((client.firstName || '').trim());
      const id = escapeHtml(client.__ID || '');
      const rid = escapeHtml(client.rid || '');
      const title = client.interventionists.length ? ` title="${escapeHtml(client.interventionists.join(', '))}"` : '';
      const via = matchedBy.length ? `<span class="client-list-via">${escapeHtml(matchedBy.join(', '))}</span>` : '';
      // Only admins can see an inactive child, so this tag only ever shows for them
      const inactive = String(client.status || '').trim().toLowerCase() === 'inactive'
        ? '<span class="client-list-inactive">Inactive</span>' : '';
      return `<button class="client-list-item${inactive ? ' is-inactive' : ''}" data-id="${id}" data-rid="${rid}"${title}>${lastName}, ${firstName}${inactive}${via}</button>`;
    }).join('')
  }</div>`;
}

// Expose accounts functions to FileMaker
window.renderAccounts = renderAccounts;
window.loadAccountDetails = loadAccountDetails;
window.renderAccountDetails = renderAccountDetails;

// Allow FileMaker to set the user list independently of renderInterface
function setUserList(users) {
  if (typeof users === 'string') {
    try { users = JSON.parse(users); } catch (e) { return; }
  }
  let list = users;
  if (users && users.value && Array.isArray(users.value)) list = users.value;
  if (Array.isArray(list)) {
    currentUserList = list;
    // Re-render if client users are already displayed
    if (currentClientUsers.length > 0) displayClientUsers();
  }
}

// Expose functions to window for FileMaker to call
window.renderInterface = renderInterface;
window.setUserList = setUserList;
window.loadChild = loadChild;
window.displaySearchResults = displaySearchResults;

// Re-render ONLY the Session Notes list. FileMaker calls this after a session
// note is completed in its own window, so the row picks up its new status.
// Deliberately not renderInterface(): a full re-render would overwrite anything
// the user has typed into the client form but not yet saved.
// Accepts the client's asJSON, a { sessionNotes: [...] } object, or a bare array.
window.refreshSessionNotes = function(payload) {
  try {
    const data = typeof payload === 'string' ? JSON.parse(payload) : (payload || {});
    const notes = Array.isArray(data) ? data : (data.sessionNotes || data.notes || []);
    displaySessionNotes(notes);
    console.log('Session notes refreshed:', Array.isArray(notes) ? notes.length : 0);
  } catch (error) {
    console.error('refreshSessionNotes failed:', error, payload);
  } finally {
    endClientNotesRefresh();
  }
};

// ===== CLIENT SESSION NOTES: REFRESH BUTTON (9/23/26) =====
// The list is only pushed when the client loads (or a note window closes), so a
// note sealed / emailed / signed elsewhere keeps its old badge until reloaded.
// Manage: Client (refreshSessionNotes) re-reads this client's notes with
// ExecuteSQL and hands them back to window.refreshSessionNotes above. Only the
// list is replaced - unsaved edits in the client form are left alone.
let clientNotesRefreshTimer = null;
function endClientNotesRefresh() {
  clearTimeout(clientNotesRefreshTimer);
  const btn = document.getElementById('clientNotesRefreshBtn');
  if (btn) {
    btn.classList.remove('is-loading');
    btn.disabled = false;
  }
}

function wireClientNotesRefresh() {
  const btn = document.getElementById('clientNotesRefreshBtn');
  if (!btn || btn.dataset.wired) return;
  btn.dataset.wired = '1';
  btn.addEventListener('click', () => {
    if (btn.classList.contains('is-loading')) return;
    const id = currentChild && currentChild.id ? currentChild.id : '';
    if (!window.FileMaker) {
      console.log('FileMaker not available - would run Manage: Client refreshSessionNotes for', id);
      return;
    }
    btn.classList.add('is-loading');
    btn.disabled = true;
    // Never leave the button stuck if FileMaker does not answer
    clearTimeout(clientNotesRefreshTimer);
    clientNotesRefreshTimer = setTimeout(endClientNotesRefresh, 15000);
    window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'refreshSessionNotes', id }));
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', wireClientNotesRefresh);
} else {
  wireClientNotesRefresh();
}
window.updateClientId = updateClientId;
window.loadDashboard = loadDashboard;
window.loadClientList = loadClientList;
window.clientStatusUpdated = clientStatusUpdated;
window.reinstateLoaded = reinstateLoaded;
window.reinstateDone = reinstateDone;
window.loadDashboardNotes = loadDashboardNotes;
window.appendDashboardNotes = appendDashboardNotes;

// App version (MirrorSync::DatabaseVersion) in the header, so users can see
// whether their copy - especially an offline iPad copy - is up to date.
function setAppVersion(version) {
  const badge = document.getElementById('appVersionBadge');
  if (!badge) return;
  const v = String(version || '').trim();
  // ExecuteSQL returns "?" on an error - show nothing rather than "v?"
  if (!v || v.startsWith('?')) {
    badge.hidden = true;
    return;
  }
  badge.textContent = /^v/i.test(v) ? v : 'v' + v;
  badge.hidden = false;
}
window.setAppVersion = setAppVersion;

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
  initInterface();
  const maxAttempts = 20;
  let attempts = 0;
  const interval = setInterval(() => {
    attempts++;
    if (window.FileMaker) {
      clearInterval(interval);
      window.FileMaker.PerformScript('Manage: Client', JSON.stringify({ mode: 'loadDashboard' }));
    } else if (attempts >= maxAttempts) {
      clearInterval(interval);
      // Dev mode: FileMaker not found — dismiss loading screen and show clients page
      switchPage('clients');
    }
  }, 100);
});