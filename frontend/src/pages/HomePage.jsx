import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { DndContext, closestCenter, PointerSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import { pdfAPI, settingsAPI, authAPI } from '../utils/api';
import PDFGrid from '../components/PDFGrid';
import AdminGrid from '../components/AdminGrid';
import SlideShowView from '../components/SlideShowView';
import UploadModal from '../components/UploadModal';
import SettingsModal from '../components/SettingsModal';
import LabelModal from '../components/LabelModal';
import LabelManagementModal from '../components/LabelManagementModal';
import PlaceholderEditModal from '../components/PlaceholderEditModal';
import AlertModal from '../components/AlertModal';
import PendingSection from '../components/PendingSection';
import DeliveryScheduleModal from '../components/DeliveryScheduleModal';
import ConfirmModal from '../components/ConfirmModal';
import useWebSocket from '../hooks/useWebSocket';
import { useDarkMode } from '../contexts/DarkModeContext';
import {
  requestNotificationPermission,
  subscribeToPushNotifications,
  showNewJobNotification,
  showJobsMovedNotification,
  showCustomAlertNotification,
} from '../utils/notifications';

function HomePage() {
  const { darkMode, toggleDarkMode, isTransitioning, targetDarkMode } = useDarkMode();
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [pdfs, setPdfs] = useState([]);
  const [pendingPdfs, setPendingPdfs] = useState([]);
  const [deliveryPdfs, setDeliveryPdfs] = useState([]);
  const [workingPdfs, setWorkingPdfs] = useState([]);
  const [workingPendingPdfs, setWorkingPendingPdfs] = useState([]);
  const [workingDeliveryPdfs, setWorkingDeliveryPdfs] = useState([]);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [settings, setSettings] = useState({
    grid_rows: 6,
    grid_cols: 4,
    aspect_ratio_width: 11,
    aspect_ratio_height: 10,
    companyName: 'Job Board',
    companyShortName: 'Job Board',
    delivery_board_rows: 2
  });
  const [editMode, setEditMode] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [uploadTargetPosition, setUploadTargetPosition] = useState(null);
  const [uploadToPending, setUploadToPending] = useState(true);
  const [uploadTargetBoard, setUploadTargetBoard] = useState(0); // 0 = main board, 1 = delivery board
  const [skipOcr, setSkipOcr] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showLabelModal, setShowLabelModal] = useState(false);
  const [showLabelManagement, setShowLabelManagement] = useState(false);
  const [showAlertModal, setShowAlertModal] = useState(false);
  const [showDeliverySchedule, setShowDeliverySchedule] = useState(false);
  const [deliverySchedule, setDeliverySchedule] = useState({});
  const [confirmDialog, setConfirmDialog] = useState({ isOpen: false, title: '', message: '', onConfirm: null });
  const [selectedPdfForLabels, setSelectedPdfForLabels] = useState(null);
  const [showPlaceholderEdit, setShowPlaceholderEdit] = useState(false);
  const [selectedPlaceholder, setSelectedPlaceholder] = useState(null);
  const [showSlotMenu, setShowSlotMenu] = useState(null);
  const [selectedPdf, setSelectedPdf] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeDragId, setActiveDragId] = useState(null);
  const [viewMode, setViewMode] = useState(() => {
    const saved = localStorage.getItem('viewMode');
    // Default to slideshow on mobile devices
    if (!saved) {
      return window.innerWidth < 768 ? 'slideshow' : 'grid';
    }
    return saved;
  });
  const [isClosingSlideshow, setIsClosingSlideshow] = useState(false);
  const [originRect, setOriginRect] = useState(null);
  const [currentSlideshowIndex, setCurrentSlideshowIndex] = useState(0);
  const [pullToRefresh, setPullToRefresh] = useState({ pulling: false, distance: 0, refreshing: false });
  const [editLock, setEditLock] = useState(null); // { lockedBy: sessionId, lockedAt: timestamp }
  // 🛡️ Security: Use cryptographically secure random values instead of Math.random()
  const [sessionId] = useState(() => {
    if (window?.crypto?.randomUUID) {
      return `session_${Date.now()}_${window.crypto.randomUUID()}`;
    } else if (window?.crypto?.getRandomValues) {
      const randomValues = new Uint32Array(4);
      window.crypto.getRandomValues(randomValues);
      const randomHex = Array.from(randomValues).map(b => b.toString(16).padStart(8, '0')).join('');
      return `session_${Date.now()}_${randomHex}`;
    } else {
      // Fallback for older browsers or test environments without window.crypto
      return `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }
  });
  const lastActivityRef = useRef(Date.now());
  const inactivityTimerRef = useRef(null);
  const [highlightedJobId, setHighlightedJobId] = useState(null);
  const [selectedMobileCardId, setSelectedMobileCardId] = useState(null);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [jobHighlights, setJobHighlights] = useState({}); // { jobId: 'new' | 'moved' }
  const navigate = useNavigate();

  // Configure drag sensors - only use touch sensor on desktop
  // On mobile in edit mode, we use tap-to-select and tap-to-move instead
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8, // 8px movement required to start drag
      },
    }),
    // Only enable touch drag on desktop, not on mobile
    ...(!isMobile ? [useSensor(TouchSensor, {
      activationConstraint: {
        delay: 250, // 250ms delay before drag starts on touch
        tolerance: 5, // 5px tolerance for movement during delay
      },
    })] : [])
  );

  // Track mobile screen size
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Job board caching and change detection functions
  const CACHE_KEY = 'job_board_state';
  const HIGHLIGHT_DURATION = 5000; // 5 seconds

  const getCachedJobState = () => {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      return cached ? JSON.parse(cached) : null;
    } catch (error) {
      console.error('Error reading cached job state:', error);
      return null;
    }
  };

  const cacheJobState = useCallback((jobs) => {
    try {
      // Only cache active board jobs (not pending)
      const activeJobs = jobs.filter(job => job && !job.is_pending);
      const jobState = activeJobs.map(job => ({
        id: job.id,
        position: job.position,
        job_number: job.job_number,
      }));
      localStorage.setItem(CACHE_KEY, JSON.stringify(jobState));
    } catch (error) {
      console.error('Error caching job state:', error);
    }
  }, []);

  const detectJobChanges = useCallback((currentJobs) => {
    const cached = getCachedJobState();
    if (!cached || cached.length === 0) {
      // No cached state, cache current state but don't highlight anything
      cacheJobState(currentJobs);
      return;
    }

    const highlights = {};

    // Only check active board jobs (not pending)
    const activeJobs = currentJobs.filter(job => job && !job.is_pending);

    // Create maps for easy lookup
    const cachedMap = new Map(cached.map(job => [job.id, job]));
    const currentMap = new Map(activeJobs.map(job => [job.id, job]));

    // Detect new jobs (in current but not in cached)
    activeJobs.forEach(job => {
      if (!cachedMap.has(job.id)) {
        highlights[job.id] = 'new';
      }
    });

    // Detect moved jobs (position changed)
    activeJobs.forEach(job => {
      const cachedJob = cachedMap.get(job.id);
      if (cachedJob && cachedJob.position !== job.position && !highlights[job.id]) {
        highlights[job.id] = 'moved';
      }
    });

    if (Object.keys(highlights).length > 0) {
      setJobHighlights(highlights);

      // Clear highlights after duration
      setTimeout(() => {
        setJobHighlights({});
      }, HIGHLIGHT_DURATION);
    }

    // Update cache with current state
    cacheJobState(currentJobs);
  }, [cacheJobState]);

  // Request notification permission on mount for all users
  useEffect(() => {
    requestNotificationPermission()
      .then(async (permission) => {
        if (permission === 'granted') {
          // Subscribe to push notifications for background delivery
          await subscribeToPushNotifications();
        }
      })
      .catch(err => {
        console.error('Error requesting notification permission:', err);
      });
  }, []);

  // Check authentication on mount
  useEffect(() => {
    setIsAuthenticated(authAPI.isAuthenticated());
  }, []);

  // Periodic token validation - verify with server every 5 minutes
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    // Verify immediately on first load
    const verifyToken = async () => {
      try {
        await authAPI.verifyToken();
        console.log('🔐 Token validated with server');
      } catch (error) {
        console.error('❌ Token validation failed:', error);
        // The 401 interceptor in api.js will handle logout automatically
      }
    };

    // Initial verification
    verifyToken();

    // Set up interval to check every 5 minutes
    const validationInterval = setInterval(verifyToken, 5 * 60 * 1000);

    return () => {
      clearInterval(validationInterval);
    };
  }, [isAuthenticated]);

  const loadData = useCallback(async () => {
    try {
      const [allPdfsRes, settingsRes] = await Promise.all([
        pdfAPI.getAll(isAuthenticated), // Include pending if authenticated
        settingsAPI.get(),
      ]);

      const allPdfs = allPdfsRes.data;

      if (isAuthenticated) {
        // Separate PDFs: pending (approval), main board, delivery board
        const pending = allPdfs.filter(pdf => pdf.is_pending);
        const mainBoard = allPdfs.filter(pdf => !pdf.is_pending && (pdf.board_section === 0 || pdf.board_section === null || pdf.board_section === undefined));
        const deliveryBoard = allPdfs.filter(pdf => !pdf.is_pending && pdf.board_section === 1);
        setPdfs(mainBoard);
        setPendingPdfs(pending);
        setDeliveryPdfs(deliveryBoard);
      } else {
        // For public view, show main board and delivery board
        const mainBoard = allPdfs.filter(pdf => pdf.board_section === 0 || pdf.board_section === null || pdf.board_section === undefined);
        const deliveryBoard = allPdfs.filter(pdf => pdf.board_section === 1);
        setPdfs(mainBoard);
        setDeliveryPdfs(deliveryBoard);
      }

      setSettings({
        grid_rows: parseInt(settingsRes.data.grid_rows),
        grid_cols: parseInt(settingsRes.data.grid_cols),
        aspect_ratio_width: parseFloat(settingsRes.data.aspect_ratio_width || 11),
        aspect_ratio_height: parseFloat(settingsRes.data.aspect_ratio_height || 10),
        companyName: settingsRes.data.companyName || 'Job Board',
        companyShortName: settingsRes.data.companyShortName || 'Job Board',
        delivery_board_rows: parseInt(settingsRes.data.delivery_board_rows || 2),
      });
    } catch (error) {
      console.error('Error loading data:', error);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Detect job changes when pdfs state updates (including on initial load)
  useEffect(() => {
    if (pdfs.length > 0 && !editMode) {
      // Only detect changes when not in edit mode
      detectJobChanges(pdfs);
    }
  }, [pdfs, editMode, detectJobChanges]);

  // Check URL parameter for highlightJob on mount
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const highlightJobId = urlParams.get('highlightJob');
    if (highlightJobId) {
      // Wait for PDFs to load, then highlight
      const waitForPdfs = setInterval(() => {
        if (pdfs.length > 0) {
          clearInterval(waitForPdfs);
          setHighlightedJobId(parseInt(highlightJobId));
          // Clean up URL
          window.history.replaceState({}, '', '/');
        }
      }, 100);
      // Clear interval after 5 seconds if PDFs don't load
      setTimeout(() => clearInterval(waitForPdfs), 5000);
    }
  }, [pdfs]);

  // Listen for service worker messages to highlight jobs
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    const handleMessage = (event) => {
      if (event.data && event.data.type === 'HIGHLIGHT_JOB') {
        console.log('[HomePage] Received highlight job message:', event.data.jobId);
        setHighlightedJobId(event.data.jobId);
      }
    };

    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleMessage);
    };
  }, []);

  // Scroll to and clear highlight after delay
  useEffect(() => {
    if (highlightedJobId && pdfs.length > 0) {
      // Scroll to the job card
      setTimeout(() => {
        const jobElement = document.querySelector(`[data-pdf-id="${highlightedJobId}"]`);
        if (jobElement) {
          jobElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 300);

      // Clear highlight after 5 seconds
      const timeout = setTimeout(() => {
        setHighlightedJobId(null);
      }, 5000);

      return () => clearTimeout(timeout);
    }
  }, [highlightedJobId, pdfs]);

  // WebSocket connection for live updates
  const handleWebSocketMessage = useCallback((message) => {
    console.log('Received update:', message.type);

    // Handle device-specific logout message
    if (message.type === 'device_logged_out') {
      console.log('🚪 Received device logout notification');
      // Clear auth state locally (don't call server again)
      authAPI.clearLocalAuth();
      setIsAuthenticated(false);
      setEditMode(false);
      setHasUnsavedChanges(false);
      // Show logout warning
      setConfirmDialog({
        isOpen: true,
        title: 'Logged Out',
        message: message.data?.message || 'You have been logged out. Please log in again to continue.',
        onConfirm: () => {
          setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: null });
          navigate('/login');
        },
        confirmText: 'Go to Login',
        showCancel: false,
        confirmStyle: 'primary',
      });
      return;
    }

    // Handle delivery schedule updates
    if (message.type === 'delivery_schedule_updated' && message.data?.schedule) {
      console.log('📅 Received delivery schedule update via WebSocket');
      setDeliverySchedule(message.data.schedule);
      return;
    }

    // Handle edit lock messages
    if (message.type === 'edit_lock_acquired') {
      const { sessionId: lockedBy, timestamp } = message.data;
      setEditLock({ lockedBy, lockedAt: timestamp });
      console.log('[Edit Lock] Acquired by session:', lockedBy);
      return;
    }

    if (message.type === 'edit_lock_released') {
      setEditLock(null);
      console.log('[Edit Lock] Released');
      return;
    }

    // Handle notifications (trigger browser notifications for updates)
    if (message.type === 'pdf_uploaded' && message.data?.is_pending === 0) {
      // Only notify for jobs uploaded directly to the board (not pending)
      showNewJobNotification(message.data?.id);
    } else if (message.type === 'job_activated') {
      // Notify when a job is moved from pending to active board
      showNewJobNotification(message.data?.id);
    } else if (message.type === 'job_uploaded_to_pending') {
      // Notify admins when a job is uploaded to pending
      if (isAuthenticated) {
        const fileName = message.data?.original_name || 'New Job';
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification('New Pending Job', {
            body: `${fileName} uploaded to pending`,
            icon: '/logo192.png',
            tag: `pending-job-${message.data?.id}`
          });
        }
      }
    } else if (message.type === 'pdfs_reordered') {
      showJobsMovedNotification();
      // Trigger job board highlighting on reorder (handled by loadData and useEffect)
    } else if (message.type === 'custom_alert') {
      showCustomAlertNotification(message.data?.message || 'Admin Alert');
    }

    // Handle metadata updates even during edit mode (OCR results)
    if (editMode && message.type === 'pdf_metadata_updated') {
      console.log('Updating metadata during edit mode:', message.data);
      const { id, job_number, construction_method, placeholder_text } = message.data;

      // Update function to apply metadata changes to a PDF
      const updatePdfMetadata = (pdf) => {
        if (pdf && pdf.id === id) {
          return { ...pdf, job_number, construction_method, placeholder_text };
        }
        return pdf;
      };

      // During edit mode, only update working copies (not main state)
      // This allows the editing admin to see OCR results in real-time
      setWorkingPdfs(prev => prev.map(updatePdfMetadata));
      setWorkingPendingPdfs(prev => prev.map(updatePdfMetadata));
      setWorkingDeliveryPdfs(prev => prev.map(updatePdfMetadata));
      return;
    }

    // Handle dark mode updates even during edit mode
    if (editMode && message.type === 'pdf_dark_mode_ready') {
      console.log('Updating dark mode images during edit mode:', message.data);
      const { id, dark_mode_images_base } = message.data;

      // Update function to apply dark mode images to a PDF
      const updatePdfDarkMode = (pdf) => {
        if (pdf && pdf.id === id) {
          return { ...pdf, dark_mode_images_base };
        }
        return pdf;
      };

      // During edit mode, only update working copies (not main state)
      // This allows the editing admin to see dark mode images in real-time
      setWorkingPdfs(prev => prev.map(updatePdfDarkMode));
      setWorkingPendingPdfs(prev => prev.map(updatePdfDarkMode));
      setWorkingDeliveryPdfs(prev => prev.map(updatePdfDarkMode));
      return;
    }

    // During edit mode, mark that external changes occurred but still apply them
    const relevantTypes = [
      'pdf_uploaded',
      'pdf_deleted',
      'pdfs_reordered',
      'pdf_labels_updated',
      'pdf_status_updated',
      'job_activated',
      'pdf_metadata_updated',
      'pdf_dark_mode_ready',
      'label_created',
      'label_updated',
      'label_deleted',
      'settings_updated',
      'custom_alert'
    ];

    if (relevantTypes.includes(message.type)) {
      // Edge case: If slideshow is open and grid is updated, clear originRect
      // It will be recaptured when user closes the slideshow
      if (viewMode === 'slideshow' &&
          ['pdf_deleted', 'pdfs_reordered', 'pdf_uploaded'].includes(message.type)) {
        console.log('[HomePage] Grid updated while slideshow open, clearing stale originRect');
        setOriginRect(null);
      }

      if (editMode) {
        // During edit mode, only apply pending uploads from other admins
        // Board changes are prevented by edit lock
        if (message.type === 'pdf_uploaded' && message.data?.is_pending) {
          console.log('Pending PDF uploaded while in edit mode - updating working copy');
          loadData().then(() => {
            setPendingPdfs(prev => {
              setWorkingPendingPdfs([...prev]);
              return prev;
            });
          });
        }
      } else {
        loadData();
      }
    }
  }, [editMode, loadData, viewMode]);

  const { send: sendWebSocketMessage, isConnected } = useWebSocket(handleWebSocketMessage, true);

  // Register device session with websocket when authenticated and connected
  // Re-register whenever WebSocket reconnects to ensure logout notifications work
  useEffect(() => {
    if (isAuthenticated && isConnected && sendWebSocketMessage) {
      const deviceSessionId = localStorage.getItem('deviceSessionId');
      if (deviceSessionId) {
        console.log('👤 Registering device session with websocket:', deviceSessionId.substring(0, 20) + '...');
        sendWebSocketMessage({
          type: 'device_register',
          data: { deviceSessionId }
        });
      }
    }
  }, [isAuthenticated, isConnected, sendWebSocketMessage]);

  // Setup 401 unauthorized callback
  useEffect(() => {
    authAPI.onUnauthorized((message) => {
      console.log('🚪 Unauthorized - clearing auth state');
      setIsAuthenticated(false);
      setEditMode(false);
      setHasUnsavedChanges(false);
      // Show warning
      setConfirmDialog({
        isOpen: true,
        title: 'Session Expired',
        message,
        onConfirm: () => {
          setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: null });
          navigate('/login');
        },
        confirmText: 'Go to Login',
        showCancel: false,
        confirmStyle: 'primary',
      });
    });
  }, [navigate]);

  // Pull-to-refresh functionality
  useEffect(() => {
    let touchStartY = 0;
    let touchStartScrollTop = 0;

    const handleTouchStart = (e) => {
      // Only enable pull-to-refresh when in grid view and not in edit mode
      if (viewMode === 'slideshow' || editMode || pullToRefresh.refreshing) return;

      const scrollTop = window.pageYOffset || document.documentElement.scrollTop;

      // Only allow pull-to-refresh when at the top of the page
      if (scrollTop === 0) {
        touchStartY = e.touches[0].clientY;
        touchStartScrollTop = scrollTop;
      }
    };

    const handleTouchMove = (e) => {
      if (viewMode === 'slideshow' || editMode || pullToRefresh.refreshing) return;
      if (touchStartY === 0) return;

      const touchY = e.touches[0].clientY;
      const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
      const pullDistance = touchY - touchStartY;

      // Only trigger if pulling down from top
      if (scrollTop === 0 && pullDistance > 0) {
        setPullToRefresh({ pulling: true, distance: Math.min(pullDistance, 100), refreshing: false });

        // Prevent default scroll when pulling
        if (pullDistance > 10) {
          e.preventDefault();
        }
      }
    };

    const handleTouchEnd = async () => {
      if (viewMode === 'slideshow' || editMode) return;

      const { pulling, distance } = pullToRefresh;

      if (pulling && distance > 60) {
        // Trigger refresh
        setPullToRefresh({ pulling: false, distance: 0, refreshing: true });

        try {
          await loadData();
        } finally {
          setTimeout(() => {
            setPullToRefresh({ pulling: false, distance: 0, refreshing: false });
          }, 500);
        }
      } else {
        // Reset if not pulled enough
        setPullToRefresh({ pulling: false, distance: 0, refreshing: false });
      }

      touchStartY = 0;
      touchStartScrollTop = 0;
    };

    document.addEventListener('touchstart', handleTouchStart, { passive: true });
    document.addEventListener('touchmove', handleTouchMove, { passive: false });
    document.addEventListener('touchend', handleTouchEnd);

    return () => {
      document.removeEventListener('touchstart', handleTouchStart);
      document.removeEventListener('touchmove', handleTouchMove);
      document.removeEventListener('touchend', handleTouchEnd);
    };
  }, [viewMode, editMode, pullToRefresh, loadData]);

  const handleLogout = async () => {
    try {
      // Call server logout endpoint to notify all devices
      await authAPI.logout();
    } catch (error) {
      console.error('Error during logout:', error);
      // Continue with local logout even if server call fails
      authAPI.logout();
    }
    setIsAuthenticated(false);
    setEditMode(false);
    setHasUnsavedChanges(false);
    navigate('/');
    // Reload to show only public PDFs
    loadData();
  };

  // Track activity to prevent inactivity timeout
  const trackActivity = useCallback(() => {
    if (editMode) {
      lastActivityRef.current = Date.now();
    }
  }, [editMode]);

  const handleReorder = (newPdfs) => {
    setWorkingPdfs(newPdfs);
    setHasUnsavedChanges(true);
    trackActivity();
  };

  const handleReorderDelivery = (newPdfs) => {
    setWorkingDeliveryPdfs(newPdfs);
    setHasUnsavedChanges(true);
    trackActivity();
  };

  const handleCancelEdit = () => {
    const performCancel = () => {
      // Release edit lock
      sendWebSocketMessage({
        type: 'edit_lock_released',
        data: { sessionId }
      });
      console.log('[Edit Lock] Released lock (cancelled)');

      // Clear inactivity timer
      if (inactivityTimerRef.current) {
        clearInterval(inactivityTimerRef.current);
        inactivityTimerRef.current = null;
      }

      // Discard changes and exit edit mode
      setEditMode(false);
      setHasUnsavedChanges(false);
      setWorkingPdfs([]);
      setWorkingPendingPdfs([]);
      setWorkingDeliveryPdfs([]);
    };

    if (hasUnsavedChanges) {
      setConfirmDialog({
        isOpen: true,
        title: 'Discard Changes',
        message: 'You have unsaved changes. Are you sure you want to discard them?',
        onConfirm: () => {
          setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: null });
          performCancel();
        }
      });
    } else {
      performCancel();
    }
  };

  const handleToggleEditMode = async () => {
    if (editMode) {
      // Exiting edit mode - save if there are changes
      if (hasUnsavedChanges) {
        try {
          const allPdfs = [];

          // Main Board PDFs - compact by removing gaps (undefined/null entries)
          // Filter out empty slots and assign sequential positions
          const compactedBoardPdfs = workingPdfs.filter(pdf => pdf);
          compactedBoardPdfs.forEach((pdf, index) => {
            allPdfs.push({
              id: pdf.id,
              position: index + 1, // Sequential position starting from 1
              is_pending: 0,
              board_section: 0
            });
          });

          // Delivery Board PDFs - compact and assign sequential positions
          const compactedDeliveryPdfs = workingDeliveryPdfs.filter(pdf => pdf);
          compactedDeliveryPdfs.forEach((pdf, index) => {
            allPdfs.push({
              id: pdf.id,
              position: index + 1, // Sequential position starting from 1
              is_pending: 0,
              board_section: 1
            });
          });

          // Pending PDFs - ensure they're marked as pending
          workingPendingPdfs.forEach((pdf, index) => {
            if (pdf) {
              allPdfs.push({
                id: pdf.id,
                position: allPdfs.length + index + 1,
                is_pending: 1,
                board_section: 0 // Default to main board section
              });
            }
          });

          // Save positions and board sections
          await pdfAPI.reorder(allPdfs.map(p => ({ id: p.id, position: p.position, board_section: p.board_section })));

          // Update status for all PDFs that changed
          const statusUpdates = [];

          allPdfs.forEach(pdfUpdate => {
            const originalPdf = [...pdfs, ...pendingPdfs, ...deliveryPdfs].find(p => p && p.id === pdfUpdate.id);
            if (originalPdf) {
              const statusChanged = originalPdf.is_pending !== pdfUpdate.is_pending;
              const boardSectionChanged = (originalPdf.board_section || 0) !== pdfUpdate.board_section;

              if (statusChanged || boardSectionChanged) {
                statusUpdates.push(pdfAPI.updateStatus(pdfUpdate.id, pdfUpdate.is_pending, pdfUpdate.board_section));
              }
            }
          });

          if (statusUpdates.length > 0) {
            await Promise.all(statusUpdates);
          }

          // Update metadata for all PDFs that changed
          const metadataUpdates = [];
          const workingAllPdfs = [...workingPdfs, ...workingPendingPdfs, ...workingDeliveryPdfs];

          workingAllPdfs.forEach(workingPdf => {
            if (!workingPdf) return;

            const originalPdf = [...pdfs, ...pendingPdfs, ...deliveryPdfs].find(p => p && p.id === workingPdf.id);

            // If no original PDF found, this is a newly uploaded job - save metadata if any exists
            if (!originalPdf) {
              if (workingPdf.job_number || workingPdf.construction_method || workingPdf.placeholder_text) {
                metadataUpdates.push(
                  pdfAPI.updateMetadata(workingPdf.id, {
                    job_number: workingPdf.job_number,
                    construction_method: workingPdf.construction_method,
                    placeholder_text: workingPdf.placeholder_text
                  })
                );
              }
              return;
            }

            // Compare existing PDF for changes
            const metadataChanged =
              originalPdf.job_number !== workingPdf.job_number ||
              originalPdf.construction_method !== workingPdf.construction_method ||
              originalPdf.placeholder_text !== workingPdf.placeholder_text;

            if (metadataChanged) {
              metadataUpdates.push(
                pdfAPI.updateMetadata(workingPdf.id, {
                  job_number: workingPdf.job_number,
                  construction_method: workingPdf.construction_method,
                  placeholder_text: workingPdf.placeholder_text
                })
              );
            }
          });

          if (metadataUpdates.length > 0) {
            await Promise.all(metadataUpdates);
          }

          await loadData();
        } catch (error) {
          console.error('Error saving changes:', error);
          alert('Failed to save changes. Please try again.');
          return;
        }
      }

      // Release edit lock
      sendWebSocketMessage({
        type: 'edit_lock_released',
        data: { sessionId }
      });
      console.log('[Edit Lock] Released lock');

      // Clear inactivity timer
      if (inactivityTimerRef.current) {
        clearInterval(inactivityTimerRef.current);
        inactivityTimerRef.current = null;
      }

      setEditMode(false);
      setHasUnsavedChanges(false);
    } else {
      // Verify token is still valid before entering edit mode
      try {
        console.log('🔐 Verifying authentication before entering edit mode...');
        await authAPI.verifyToken();
        console.log('✅ Token verified successfully');
      } catch (error) {
        console.error('❌ Token verification failed:', error);
        // The 401 interceptor will handle logout and show the warning
        return;
      }

      // Check if edit mode is locked by another admin
      if (editLock && editLock.lockedBy !== sessionId) {
        // Check if lock is stale (more than 6 minutes old)
        const lockAge = Date.now() - editLock.lockedAt;
        if (lockAge < 6 * 60 * 1000) { // 6 minutes
          alert('Another admin is currently in edit mode. Please wait until they finish.');
          return;
        }
        console.log('[Edit Lock] Stale lock detected, proceeding');
      }

      // Entering edit mode - acquire lock
      sendWebSocketMessage({
        type: 'edit_lock_acquired',
        data: { sessionId, timestamp: Date.now() }
      });
      console.log('[Edit Lock] Acquired lock');

      setEditMode(true);
      setWorkingPdfs([...pdfs]);
      setWorkingPendingPdfs([...pendingPdfs]);
      setWorkingDeliveryPdfs([...deliveryPdfs]);
      setHasUnsavedChanges(false);
      lastActivityRef.current = Date.now();

      // Start inactivity timer (check every 30 seconds)
      inactivityTimerRef.current = setInterval(() => {
        const inactiveTime = Date.now() - lastActivityRef.current;
        if (inactiveTime >= 5 * 60 * 1000) { // 5 minutes
          console.log('[Edit Lock] Inactivity timeout - auto-exiting edit mode');
          alert('Edit mode automatically closed due to 5 minutes of inactivity.');
          handleCancelEdit();
        }
      }, 30000); // Check every 30 seconds
    }
  };

  const handleDelete = (id) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Delete PDF',
      message: 'Are you sure you want to delete this PDF?',
      onConfirm: async () => {
        setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: null });
        try {
          // Check if this is a pending PDF before deleting
          const isPendingPdf = workingPendingPdfs.some(pdf => pdf && pdf.id === id);

          await pdfAPI.delete(id);

          if (editMode) {
            setWorkingPdfs(workingPdfs.filter((pdf) => pdf && pdf.id !== id));
            setWorkingPendingPdfs(workingPendingPdfs.filter((pdf) => pdf && pdf.id !== id));
            setWorkingDeliveryPdfs(workingDeliveryPdfs.filter((pdf) => pdf && pdf.id !== id));

            // Also update main state for pending PDFs to keep in sync
            if (isPendingPdf) {
              setPendingPdfs(pendingPdfs.filter((pdf) => pdf && pdf.id !== id));
              // Pending PDF deletes are independent - don't mark as having unsaved changes
            } else {
              // Board PDF deletes require clicking "Save" to update positions
              setHasUnsavedChanges(true);
              trackActivity();
            }
          } else {
            setPdfs(pdfs.filter((pdf) => pdf && pdf.id !== id));
            setPendingPdfs(pendingPdfs.filter((pdf) => pdf && pdf.id !== id));
            setDeliveryPdfs(deliveryPdfs.filter((pdf) => pdf && pdf.id !== id));
          }
        } catch (error) {
          console.error('Error deleting PDF:', error);
          alert('Failed to delete PDF');
        }
      }
    });
  };

  const handleUploadSuccess = async (uploadedPdf) => {
    setShowUpload(false);
    setUploadTargetPosition(null);
    setUploadToPending(true);
    setUploadTargetBoard(0);

    if (editMode && uploadedPdf) {
      // Uploads to pending are independent and don't require "Save"
      if (uploadedPdf.is_pending) {
        // Reload data to get the uploaded PDF from backend
        await loadData();
        // Update working copies to include the new pending PDF
        setPdfs(prev => {
          setWorkingPdfs([...prev]);
          return prev;
        });
        setPendingPdfs(prev => {
          setWorkingPendingPdfs([...prev]);
          return prev;
        });
        // Don't mark as having unsaved changes - pending uploads are independent
      } else {
        // Uploads to board positions still require saving
        // Check which board this upload is for
        const isDeliveryBoard = uploadedPdf.board_section === 1;

        if (uploadTargetPosition !== null) {
          if (isDeliveryBoard) {
            const newWorkingDeliveryPdfs = [...workingDeliveryPdfs];
            newWorkingDeliveryPdfs.splice(uploadTargetPosition - 1, 0, uploadedPdf);
            setWorkingDeliveryPdfs(newWorkingDeliveryPdfs);
          } else {
            const newWorkingPdfs = [...workingPdfs];
            newWorkingPdfs.splice(uploadTargetPosition - 1, 0, uploadedPdf);
            setWorkingPdfs(newWorkingPdfs);
          }
        } else {
          if (isDeliveryBoard) {
            setWorkingDeliveryPdfs([...workingDeliveryPdfs, uploadedPdf]);
          } else {
            setWorkingPdfs([...workingPdfs, uploadedPdf]);
          }
        }
        setHasUnsavedChanges(true);
      }
    } else {
      await loadData();
    }
  };

  const handleUploadToPending = () => {
    setUploadTargetPosition(null);
    setUploadToPending(true);
    setUploadTargetBoard(0);
    setSkipOcr(false);
    setShowUpload(true);
  };

  const handleSettingsSave = async (newSettings) => {
    try {
      await settingsAPI.update(newSettings);
      setSettings(newSettings);
      setShowSettings(false);
      loadData();
    } catch (error) {
      console.error('Error updating settings:', error);
      alert('Failed to update settings');
    }
  };

  const handleLabelClick = (pdf) => {
    setSelectedPdfForLabels(pdf);
    setShowLabelModal(true);
  };

  const handleLabelSuccess = async () => {
    setShowLabelModal(false);
    const pdfId = selectedPdfForLabels?.id;
    setSelectedPdfForLabels(null);

    // Always refresh data after label changes to ensure consistency
    await loadData();
  };

  const handleMetadataUpdate = async (pdfId, metadata) => {
    // Check if this is a pending PDF
    const isPendingPdf = workingPendingPdfs.some(pdf => pdf && pdf.id === pdfId);

    // Update working copies
    setWorkingPdfs(prevWorking =>
      prevWorking.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
    );
    setWorkingPendingPdfs(prevWorking =>
      prevWorking.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
    );
    setWorkingDeliveryPdfs(prevWorking =>
      prevWorking.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
    );

    if (!editMode) {
      setPdfs(prevPdfs =>
        prevPdfs.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
      );
      setPendingPdfs(prevPending =>
        prevPending.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
      );
      setDeliveryPdfs(prevDelivery =>
        prevDelivery.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
      );
    } else {
      // Pending PDF metadata updates are independent and save immediately
      if (isPendingPdf) {
        try {
          await pdfAPI.updateMetadata(pdfId, metadata);
          // Update main state as well to keep in sync
          setPendingPdfs(prevPending =>
            prevPending.map(pdf => (pdf && pdf.id === pdfId) ? { ...pdf, ...metadata } : pdf)
          );
          // Don't mark as having unsaved changes - pending metadata updates are independent
        } catch (error) {
          console.error('Error saving pending PDF metadata:', error);
          alert('Failed to save metadata changes');
        }
      } else {
        // Board PDF metadata updates require clicking "Save"
        setHasUnsavedChanges(true);
        trackActivity();
      }
    }
  };

  const handleSlotMenuOpen = (position) => {
    setShowSlotMenu(position);
  };

  const handleSlotMenuClose = () => {
    setShowSlotMenu(null);
  };

  const handleAddPlaceholder = async (position) => {
    try {
      const response = await pdfAPI.createPlaceholder(position + 1, 0, editMode);
      const placeholder = response.data;
      setShowSlotMenu(null);

      if (editMode && placeholder) {
        const newWorkingPdfs = [...workingPdfs];
        newWorkingPdfs[position] = placeholder;
        setWorkingPdfs(newWorkingPdfs);
        setHasUnsavedChanges(true);
      } else {
        await loadData();
      }
    } catch (error) {
      console.error('Error creating placeholder:', error);
      alert('Failed to create placeholder');
    }
  };

  const handleAddPlaceholderDelivery = async (position) => {
    try {
      const response = await pdfAPI.createPlaceholder(position + 1, 1, editMode); // board_section = 1
      const placeholder = response.data;
      setShowSlotMenu(null);

      if (editMode && placeholder) {
        const newWorkingDeliveryPdfs = [...workingDeliveryPdfs];
        newWorkingDeliveryPdfs[position] = placeholder;
        setWorkingDeliveryPdfs(newWorkingDeliveryPdfs);
        setHasUnsavedChanges(true);
      } else {
        await loadData();
      }
    } catch (error) {
      console.error('Error creating placeholder:', error);
      alert('Failed to create placeholder');
    }
  };

  const handleEditPlaceholder = (placeholder) => {
    setSelectedPlaceholder(placeholder);
    setShowPlaceholderEdit(true);
  };

  const handleSavePlaceholder = (newText) => {
    if (!selectedPlaceholder) return;

    // Update the placeholder text in workingPdfs (local state only)
    // The actual backend update will happen when the main Save button is clicked
    const updatePlaceholderText = (pdf) => {
      if (pdf && pdf.id === selectedPlaceholder.id) {
        return { ...pdf, placeholder_text: newText };
      }
      return pdf;
    };

    setWorkingPdfs(prev => prev.map(updatePlaceholderText));
    setWorkingPendingPdfs(prev => prev.map(updatePlaceholderText));
    setWorkingDeliveryPdfs(prev => prev.map(updatePlaceholderText));
    setHasUnsavedChanges(true); // Mark that there are unsaved changes
    setShowPlaceholderEdit(false);
    setSelectedPlaceholder(null);
  };

  const handleUploadToSlot = (position) => {
    setUploadTargetPosition(position + 1);
    setUploadToPending(false);
    setUploadTargetBoard(0);
    setSkipOcr(false);
    setShowSlotMenu(null);
    setShowUpload(true);
  };

  const handleUploadCustomToSlot = (position) => {
    setUploadTargetPosition(position + 1);
    setUploadToPending(false);
    setUploadTargetBoard(0);
    setSkipOcr(true); // Skip OCR for custom uploads
    setShowSlotMenu(null);
    setShowUpload(true);
  };

  const handleUploadToSlotDelivery = (position) => {
    setUploadTargetPosition(position + 1);
    setUploadToPending(false);
    setUploadTargetBoard(1);
    setSkipOcr(false);
    setShowSlotMenu(null);
    setShowUpload(true);
  };

  const handleUploadCustomToSlotDelivery = (position) => {
    setUploadTargetPosition(position + 1);
    setUploadToPending(false);
    setUploadTargetBoard(1);
    setSkipOcr(true); // Skip OCR for custom uploads
    setShowSlotMenu(null);
    setShowUpload(true);
  };

  const handleMovePdfToBoard = (pdfId) => {
    const pdfToMove = workingPendingPdfs.find(pdf => pdf && pdf.id === pdfId);
    if (!pdfToMove) return;

    const updatedPdf = { ...pdfToMove, is_pending: 0 };
    setWorkingPendingPdfs(workingPendingPdfs.filter(pdf => pdf && pdf.id !== pdfId));
    setWorkingPdfs([...workingPdfs, updatedPdf]);
    setHasUnsavedChanges(true);
  };

  const handleMoveAllPdfsToBoard = () => {
    if (workingPendingPdfs.length === 0) return;

    setConfirmDialog({
      isOpen: true,
      title: 'Move All to Board',
      message: `Add all ${workingPendingPdfs.length} pending PDFs to the board?`,
      onConfirm: () => {
        setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: null });
        const movedPdfs = workingPendingPdfs.filter(pdf => pdf).map(pdf => ({ ...pdf, is_pending: 0 }));
        setWorkingPdfs([...workingPdfs, ...movedPdfs]);
        setWorkingPendingPdfs([]);
        setHasUnsavedChanges(true);
      }
    });
  };

  const handleMovePdfToPending = (pdfId) => {
    const pdfToMove = workingPdfs.find(pdf => pdf && pdf.id === pdfId);
    if (!pdfToMove) return;

    const updatedPdf = { ...pdfToMove, is_pending: 1 };
    const newWorkingPdfs = workingPdfs.map(pdf => (pdf && pdf.id === pdfId) ? undefined : pdf);
    setWorkingPdfs(newWorkingPdfs);
    setWorkingPendingPdfs([...workingPendingPdfs, updatedPdf]);
    setHasUnsavedChanges(true);
  };

  // Drag handlers for @dnd-kit
  const handleDragStart = (event) => {
    setActiveDragId(event.active.id);
  };

  const handleDragEnd = (event) => {
    setActiveDragId(null);

    const { active, over } = event;

    if (!over) {
      return;
    }

    const activeData = active.data.current;
    const overId = over.id;

    if (!activeData) {
      return;
    }

    const sourceContainer = activeData.container;
    const sourcePdf = activeData.pdf;
    const sourceIndex = activeData.index;

    let destContainer = null;
    let destIndex = null;

    if (typeof overId === 'string') {
      if (overId.startsWith('board-')) {
        destContainer = 'board';
        destIndex = parseInt(overId.split('-')[1]);
      } else if (overId.startsWith('delivery-board-')) {
        destContainer = 'delivery-board';
        destIndex = parseInt(overId.split('-')[2]);
      } else if (overId === 'pending-container') {
        destContainer = 'pending';
        destIndex = workingPendingPdfs.length;
      }
    }

    if (!destContainer) {
      return;
    }

    // Handle dragging within board
    if (sourceContainer === 'board' && destContainer === 'board') {
      if (sourceIndex === destIndex) {
        return;
      }

      const newPdfs = [...workingPdfs];
      const movedItem = newPdfs[sourceIndex];

      // Check if destination is empty or occupied
      if (!newPdfs[destIndex]) {
        // Destination is empty - simple move, leaving source empty
        newPdfs[destIndex] = movedItem;
        newPdfs[sourceIndex] = undefined;
      } else {
        // Destination is occupied - smart shift that fills existing gaps
        // Remove item from source first (creates a gap)
        newPdfs[sourceIndex] = undefined;

        // Collect all non-empty items from destination onwards
        // This automatically excludes the source position since it's now undefined
        const itemsToShift = [];
        for (let i = destIndex; i < newPdfs.length; i++) {
          if (newPdfs[i] !== undefined) {
            itemsToShift.push(newPdfs[i]);
          }
        }

        // Place moved item at destination
        newPdfs[destIndex] = movedItem;

        // Place the displaced items sequentially starting at destIndex + 1
        // This compresses them together, naturally filling the gap left by the moved item
        for (let i = 0; i < itemsToShift.length; i++) {
          newPdfs[destIndex + 1 + i] = itemsToShift[i];
        }

        // Clear any remaining positions beyond where we wrote
        for (let i = destIndex + 1 + itemsToShift.length; i < newPdfs.length; i++) {
          newPdfs[i] = undefined;
        }
      }

      setWorkingPdfs(newPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging from pending to board
    else if (sourceContainer === 'pending' && destContainer === 'board') {
      const newPendingPdfs = [...workingPendingPdfs];
      newPendingPdfs.splice(sourceIndex, 1);

      const newBoardPdfs = [...workingPdfs];
      const updatedPdf = { ...sourcePdf, is_pending: 0 };
      const destPdfItem = newBoardPdfs[destIndex];

      newBoardPdfs[destIndex] = updatedPdf;

      if (destPdfItem) {
        newBoardPdfs.push(destPdfItem);
      }

      setWorkingPendingPdfs(newPendingPdfs);
      setWorkingPdfs(newBoardPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging from board to pending
    else if (sourceContainer === 'board' && destContainer === 'pending') {
      if (sourcePdf.is_placeholder) {
        console.log('Cannot move placeholder to pending');
        return;
      }

      const newBoardPdfs = [...workingPdfs];
      newBoardPdfs[sourceIndex] = undefined;

      const newPendingPdfs = [...workingPendingPdfs];
      const updatedPdf = { ...sourcePdf, is_pending: 1 };
      newPendingPdfs.push(updatedPdf);

      setWorkingPdfs(newBoardPdfs);
      setWorkingPendingPdfs(newPendingPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging within delivery board
    else if (sourceContainer === 'delivery-board' && destContainer === 'delivery-board') {
      if (sourceIndex === destIndex) {
        return;
      }

      const newPdfs = [...workingDeliveryPdfs];
      const movedItem = newPdfs[sourceIndex];

      if (!newPdfs[destIndex]) {
        newPdfs[destIndex] = movedItem;
        newPdfs[sourceIndex] = undefined;
      } else {
        newPdfs[sourceIndex] = undefined;

        const itemsToShift = [];
        for (let i = destIndex; i < newPdfs.length; i++) {
          if (newPdfs[i] !== undefined) {
            itemsToShift.push(newPdfs[i]);
          }
        }

        newPdfs[destIndex] = movedItem;

        for (let i = 0; i < itemsToShift.length; i++) {
          newPdfs[destIndex + 1 + i] = itemsToShift[i];
        }

        for (let i = destIndex + 1 + itemsToShift.length; i < newPdfs.length; i++) {
          newPdfs[i] = undefined;
        }
      }

      setWorkingDeliveryPdfs(newPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging from board to delivery board
    else if (sourceContainer === 'board' && destContainer === 'delivery-board') {
      const newBoardPdfs = [...workingPdfs];
      newBoardPdfs[sourceIndex] = undefined;

      const newDeliveryPdfs = [...workingDeliveryPdfs];
      const updatedPdf = { ...sourcePdf, board_section: 1 };
      newDeliveryPdfs[destIndex] = updatedPdf;

      setWorkingPdfs(newBoardPdfs);
      setWorkingDeliveryPdfs(newDeliveryPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging from delivery board to board
    else if (sourceContainer === 'delivery-board' && destContainer === 'board') {
      const newDeliveryPdfs = [...workingDeliveryPdfs];
      newDeliveryPdfs[sourceIndex] = undefined;

      const newBoardPdfs = [...workingPdfs];
      const updatedPdf = { ...sourcePdf, board_section: 0 };
      newBoardPdfs[destIndex] = updatedPdf;

      setWorkingDeliveryPdfs(newDeliveryPdfs);
      setWorkingPdfs(newBoardPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging from pending to delivery board
    else if (sourceContainer === 'pending' && destContainer === 'delivery-board') {
      const newPendingPdfs = [...workingPendingPdfs];
      newPendingPdfs.splice(sourceIndex, 1);

      const newDeliveryPdfs = [...workingDeliveryPdfs];
      const updatedPdf = { ...sourcePdf, is_pending: 0, board_section: 1 };
      const destPdfItem = newDeliveryPdfs[destIndex];

      newDeliveryPdfs[destIndex] = updatedPdf;

      if (destPdfItem) {
        newDeliveryPdfs.push(destPdfItem);
      }

      setWorkingPendingPdfs(newPendingPdfs);
      setWorkingDeliveryPdfs(newDeliveryPdfs);
      setHasUnsavedChanges(true);
    }
    // Handle dragging from delivery board to pending
    else if (sourceContainer === 'delivery-board' && destContainer === 'pending') {
      if (sourcePdf.is_placeholder) {
        console.log('Cannot move placeholder to pending');
        return;
      }

      const newDeliveryPdfs = [...workingDeliveryPdfs];
      newDeliveryPdfs[sourceIndex] = undefined;

      const newPendingPdfs = [...workingPendingPdfs];
      const updatedPdf = { ...sourcePdf, is_pending: 1, board_section: 0 };
      newPendingPdfs.push(updatedPdf);

      setWorkingDeliveryPdfs(newDeliveryPdfs);
      setWorkingPendingPdfs(newPendingPdfs);
      setHasUnsavedChanges(true);
    }
  };

  const handleDragCancel = () => {
    setActiveDragId(null);
  };

  // Tap-to-move: when a card is selected, tapping another slot moves it there
  // Works on mobile, tablet, and desktop when in edit mode
  const handleMobileTapToMove = (targetIndex) => {
    if (!editMode || !selectedMobileCardId) {
      return;
    }

    // Find the source index of the selected card
    const sourceIndex = workingPdfs.findIndex(pdf => pdf && `pdf-${pdf.id}` === selectedMobileCardId);

    if (sourceIndex === -1 || sourceIndex === targetIndex) {
      // Deselect if tapping the same card
      setSelectedMobileCardId(null);
      return;
    }

    const newPdfs = [...workingPdfs];
    const movedItem = newPdfs[sourceIndex];

    // Check if destination is empty or occupied
    if (!newPdfs[targetIndex]) {
      // Destination is empty - simple move, leaving source empty
      newPdfs[targetIndex] = movedItem;
      newPdfs[sourceIndex] = undefined;
    } else {
      // Destination is occupied - smart shift that fills existing gaps
      // Remove item from source first (creates a gap)
      newPdfs[sourceIndex] = undefined;

      // Collect all non-empty items from destination onwards
      // This automatically excludes the source position since it's now undefined
      const itemsToShift = [];
      for (let i = targetIndex; i < newPdfs.length; i++) {
        if (newPdfs[i] !== undefined) {
          itemsToShift.push(newPdfs[i]);
        }
      }

      // Place moved item at destination
      newPdfs[targetIndex] = movedItem;

      // Place the displaced items sequentially starting at targetIndex + 1
      // This compresses them together, naturally filling the gap left by the moved item
      for (let i = 0; i < itemsToShift.length; i++) {
        newPdfs[targetIndex + 1 + i] = itemsToShift[i];
      }

      // Clear any remaining positions beyond where we wrote
      for (let i = targetIndex + 1 + itemsToShift.length; i < newPdfs.length; i++) {
        newPdfs[i] = undefined;
      }
    }

    setWorkingPdfs(newPdfs);
    setHasUnsavedChanges(true);
    setSelectedMobileCardId(null); // Deselect after moving
  };

  const handleMobileTapToMoveDelivery = (targetIndex) => {
    if (!editMode || !selectedMobileCardId) {
      return;
    }

    // Find the source index of the selected card in delivery board
    const sourceIndex = workingDeliveryPdfs.findIndex(pdf => pdf && `pdf-${pdf.id}` === selectedMobileCardId);

    if (sourceIndex === -1 || sourceIndex === targetIndex) {
      // Deselect if tapping the same card
      setSelectedMobileCardId(null);
      return;
    }

    const newPdfs = [...workingDeliveryPdfs];
    const movedItem = newPdfs[sourceIndex];

    // Check if destination is empty or occupied
    if (!newPdfs[targetIndex]) {
      // Destination is empty - simple move, leaving source empty
      newPdfs[targetIndex] = movedItem;
      newPdfs[sourceIndex] = undefined;
    } else {
      // Destination is occupied - smart shift that fills existing gaps
      newPdfs[sourceIndex] = undefined;

      const itemsToShift = [];
      for (let i = targetIndex; i < newPdfs.length; i++) {
        if (newPdfs[i] !== undefined) {
          itemsToShift.push(newPdfs[i]);
        }
      }

      newPdfs[targetIndex] = movedItem;

      for (let i = 0; i < itemsToShift.length; i++) {
        newPdfs[targetIndex + 1 + i] = itemsToShift[i];
      }

      for (let i = targetIndex + 1 + itemsToShift.length; i < newPdfs.length; i++) {
        newPdfs[i] = undefined;
      }
    }

    setWorkingDeliveryPdfs(newPdfs);
    setHasUnsavedChanges(true);
    setSelectedMobileCardId(null); // Deselect after moving
  };

  const handlePdfClick = (pdf, event) => {
    // Only allow slideshow in non-edit mode
    if (editMode) return;

    // Use filtered pdfs (no nulls/undefined) for consistent indexing with SlideShowView
    const displayPdfs = pdfs.filter(p => p);
    const clickedIndex = displayPdfs.findIndex(p => p.id === pdf.id);

    console.log('[HomePage] handlePdfClick DEBUG:');
    console.log('  - Clicked PDF:', pdf);
    console.log('  - Total pdfs (with nulls):', pdfs.length);
    console.log('  - displayPdfs (filtered):', displayPdfs.length);
    console.log('  - Clicked index in displayPdfs:', clickedIndex);
    console.log('  - displayPdfs:', displayPdfs.map(p => ({ id: p.id, is_placeholder: p.is_placeholder })));

    // Capture the clicked element's position for zoom animation
    // Walk up the DOM to find the clickable div container
    let target = event.target;
    while (target && !target.classList.contains('cursor-pointer')) {
      target = target.parentElement;
    }

    if (target) {
      const rect = target.getBoundingClientRect();
      const openingScrollY = window.scrollY || window.pageYOffset;
      setOriginRect({
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        // Store viewport scroll position for edge case handling
        scrollX: window.scrollX || window.pageXOffset,
        scrollY: openingScrollY, // Capture current scroll position
      });
      console.log('[HomePage] Captured origin rect:', rect);
    }

    setViewMode('slideshow');
    localStorage.setItem('viewMode', 'slideshow');

    if (clickedIndex >= 0) {
      setSelectedPdf(pdf);
    }
  };

  const toggleViewMode = () => {
    console.log('[HomePage] toggleViewMode called, current viewMode:', viewMode);
    if (viewMode === 'slideshow') {
      // Exiting slideshow - simple fade-out
      console.log('[HomePage] Exiting slideshow via toggle');
      setViewMode('grid');
      localStorage.setItem('viewMode', 'grid');
      setIsClosingSlideshow(true);
    } else {
      // Entering slideshow - capture first item's rect before switching
      console.log('[HomePage] Entering slideshow via toggle, capturing first item rect');
      const gridContainer = document.querySelector('.grid');
      if (gridContainer) {
        const cards = gridContainer.querySelectorAll('.cursor-pointer');
        if (cards.length > 0) {
          const firstCard = cards[0];
          const rect = firstCard.getBoundingClientRect();
          const openingScrollY = window.scrollY || window.pageYOffset;
          setOriginRect({
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            scrollX: window.scrollX || window.pageXOffset,
            scrollY: openingScrollY,
          });
          console.log('[HomePage] Captured origin rect for toggle entry:', rect);
        }
      }
      // Switch to slideshow after capturing rect
      setViewMode('slideshow');
      localStorage.setItem('viewMode', 'slideshow');
      setSelectedPdf(null);
    }
  };

  const handleInitiateClose = () => {
    // Simple fade-out - no complex positioning needed
    console.log('[HomePage] handleInitiateClose called');

    // Switch to grid view immediately so it's already rendered underneath
    setViewMode('grid');
    localStorage.setItem('viewMode', 'grid');

    // Start fade-out animation
    setIsClosingSlideshow(true);
  };

  const handleSlideshowAnimationComplete = () => {
    // Called after zoom-out animation completes
    console.log('[HomePage] handleSlideshowAnimationComplete called, cleaning up');
    // Grid view already set in handleInitiateClose, just clean up states
    setSelectedPdf(null);
    setIsClosingSlideshow(false);
    setOriginRect(null); // Clear origin rect after animation
  };

  if (loading) {
    return (
      <div className={`min-h-screen bg-gray-100 dark:bg-gray-900 flex items-center justify-center ${!isTransitioning ? 'transition-colors' : ''}`}>
        <div className={`text-xl text-gray-600 dark:text-gray-400 ${!isTransitioning ? 'transition-colors' : ''}`}>Loading...</div>
      </div>
    );
  }

  const gridContent = () => {
    // Only animate in grid view, not in slideshow
    const shouldAnimate = isTransitioning && viewMode === 'grid';

    console.log('[HomePage] gridContent render:', {
      isTransitioning,
      viewMode,
      shouldAnimate,
      editMode
    });

    if (isAuthenticated && editMode) {
      return (
        <AdminGrid
          pdfs={workingPdfs}
          rows={settings.grid_rows}
          cols={settings.grid_cols}
          aspectWidth={settings.aspect_ratio_width}
          aspectHeight={settings.aspect_ratio_height}
          editMode={editMode}
          onReorder={handleReorder}
          onDelete={handleDelete}
          onLabelClick={handleLabelClick}
          onMetadataUpdate={handleMetadataUpdate}
          onSlotMenuOpen={handleSlotMenuOpen}
          showSlotMenu={showSlotMenu}
          onSlotMenuClose={handleSlotMenuClose}
          onAddPlaceholder={handleAddPlaceholder}
          onUploadToSlot={handleUploadToSlot}
          onUploadCustomToSlot={handleUploadCustomToSlot}
          onMoveToPending={handleMovePdfToPending}
          onEditPlaceholder={handleEditPlaceholder}
          isTransitioning={shouldAnimate}
          isMobile={isMobile}
          selectedMobileCardId={selectedMobileCardId}
          onMobileCardSelect={setSelectedMobileCardId}
          onMobileTapToMove={handleMobileTapToMove}
          jobHighlights={jobHighlights}
        />
      );
    }

    return (
      <PDFGrid
        pdfs={pdfs}
        rows={settings.grid_rows}
        cols={settings.grid_cols}
        aspectWidth={settings.aspect_ratio_width}
        aspectHeight={settings.aspect_ratio_height}
        onPdfClick={handlePdfClick}
        isTransitioning={shouldAnimate}
        highlightedJobId={highlightedJobId}
        jobHighlights={jobHighlights}
      />
    );
  };

  const deliveryBoardContent = () => {
    const shouldAnimate = isTransitioning && viewMode === 'grid';
    // Calculate animation offset so delivery board starts after main board
    const mainBoardSlots = settings.grid_rows * settings.grid_cols;
    const animationIndexOffset = mainBoardSlots; // Start after main board's last slot

    if (isAuthenticated && editMode) {
      return (
        <AdminGrid
          pdfs={workingDeliveryPdfs}
          rows={settings.delivery_board_rows}
          cols={settings.grid_cols}
          aspectWidth={settings.aspect_ratio_width}
          aspectHeight={settings.aspect_ratio_height}
          editMode={editMode}
          onReorder={handleReorderDelivery}
          onDelete={handleDelete}
          onLabelClick={handleLabelClick}
          onMetadataUpdate={handleMetadataUpdate}
          onSlotMenuOpen={handleSlotMenuOpen}
          showSlotMenu={showSlotMenu}
          onSlotMenuClose={handleSlotMenuClose}
          onAddPlaceholder={handleAddPlaceholderDelivery}
          onUploadToSlot={handleUploadToSlotDelivery}
          onUploadCustomToSlot={handleUploadCustomToSlotDelivery}
          onMoveToPending={handleMovePdfToPending}
          onEditPlaceholder={handleEditPlaceholder}
          isTransitioning={shouldAnimate}
          isMobile={isMobile}
          selectedMobileCardId={selectedMobileCardId}
          onMobileCardSelect={setSelectedMobileCardId}
          onMobileTapToMove={handleMobileTapToMoveDelivery}
          jobHighlights={jobHighlights}
          boardSection={1}
          animationIndexOffset={animationIndexOffset}
        />
      );
    }

    return (
      <PDFGrid
        pdfs={deliveryPdfs}
        rows={settings.delivery_board_rows}
        cols={settings.grid_cols}
        aspectWidth={settings.aspect_ratio_width}
        aspectHeight={settings.aspect_ratio_height}
        onPdfClick={handlePdfClick}
        isTransitioning={shouldAnimate}
        highlightedJobId={highlightedJobId}
        jobHighlights={jobHighlights}
        animationIndexOffset={animationIndexOffset}
      />
    );
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-100 to-gray-200 dark:from-gray-900 dark:to-gray-800 relative transition-colors">
      {/* Pull-to-Refresh Indicator */}
      {(pullToRefresh.pulling || pullToRefresh.refreshing) && (
        <div
          className="fixed top-0 left-0 right-0 z-50 flex justify-center transition-all duration-200"
          style={{
            transform: `translateY(${pullToRefresh.pulling ? Math.min(pullToRefresh.distance - 60, 40) : 0}px) translateZ(0)`,
            opacity: pullToRefresh.refreshing ? 1 : Math.min(pullToRefresh.distance / 80, 1),
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden'
          }}
        >
          <div className="mt-4 bg-white dark:bg-gray-800 rounded-full p-3 shadow-lg">
            {pullToRefresh.refreshing ? (
              <svg className="w-6 h-6 text-blue-600 dark:text-blue-400 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
            ) : (
              <svg
                className="w-6 h-6 text-gray-600 dark:text-gray-300 transition-transform duration-200"
                style={{ transform: `rotate(${Math.min(pullToRefresh.distance * 3, 180)}deg)` }}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            )}
          </div>
        </div>
      )}

      {/* Header */}
      <header className="bg-white dark:bg-gray-800 shadow-sm relative z-10 transition-colors">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-3 sm:py-4">
          <div className="flex justify-between items-center">
            <h1 className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-white transition-colors">
              <span className="hidden sm:inline">{settings.companyName}</span>
              <span className="sm:hidden">{settings.companyShortName}</span>
            </h1>
            <div className="flex items-center space-x-2 sm:space-x-4">
            <button
              onClick={() => setShowDeliverySchedule(true)}
              className="flex items-center gap-2 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors shadow-sm font-medium text-sm"
              title="View this week's delivery schedule"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="hidden sm:inline">Delivery Schedule</span>
            </button>
            {!editMode && (
              <button
                onClick={toggleViewMode}
                className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                title={viewMode === 'grid' ? 'Slideshow View' : 'Grid View'}
              >
                {viewMode === 'grid' ? (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                ) : (
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
                  </svg>
                )}
              </button>
            )}
            <button
              onClick={(e) => toggleDarkMode(e)}
              className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              title={darkMode ? 'Light Mode' : 'Dark Mode'}
            >
              {darkMode ? (
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                </svg>
              ) : (
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                </svg>
              )}
            </button>
            <a
              href="/manage-notifications.html"
              className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
              title="Manage Notifications"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
              </svg>
            </a>
              {isAuthenticated ? (
                <button
                  onClick={handleLogout}
                  className="text-xs sm:text-sm text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors px-2 py-1 sm:px-0 sm:py-0"
                  title="Logout from admin account"
                >
                  Logout
                </button>
              ) : (
                <button
                  onClick={() => navigate('/login')}
                  className="text-xs sm:text-sm text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors px-2 py-1 sm:px-0 sm:py-0"
                  title="Login to admin panel"
                >
                  Admin
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Admin Toolbar - Only visible when authenticated */}
      {isAuthenticated && (
        <div
          className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 transition-colors overflow-x-auto relative z-10"
          style={{
            transform: 'translateZ(0)',
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden'
          }}
        >
          <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2 sm:py-3">
            <div className="flex flex-nowrap sm:flex-wrap gap-2 sm:gap-3 min-w-max sm:min-w-0">
              <button
                onClick={handleToggleEditMode}
                className={`px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg font-medium ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap ${
                  editMode
                    ? 'bg-blue-600 text-white hover:bg-blue-700'
                    : 'bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-200 dark:hover:bg-gray-600'
                }`}
                title={editMode ? (hasUnsavedChanges ? 'Save changes and exit edit mode' : 'Exit edit mode') : 'Enter edit mode to reorder and manage jobs'}
              >
                {editMode ? 'Save' : 'Edit'}
              </button>
              {editMode && (
                <>
                  <button
                    onClick={handleCancelEdit}
                    className={`px-3 sm:px-4 py-1.5 sm:py-2 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap`}
                    title="Discard all changes and exit edit mode"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => setShowSettings(true)}
                    className={`px-3 sm:px-4 py-1.5 sm:py-2 bg-purple-600 text-white rounded-lg font-medium hover:bg-purple-700 ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap`}
                    title="Configure grid size and aspect ratio"
                  >
                    <span className="hidden sm:inline">Grid Settings</span>
                    <span className="sm:hidden">Grid</span>
                  </button>
                  <button
                    onClick={() => setShowLabelManagement(true)}
                    className={`px-3 sm:px-4 py-1.5 sm:py-2 bg-indigo-600 text-white rounded-lg font-medium hover:bg-indigo-700 ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap`}
                    title="Create, edit, and delete job labels"
                  >
                    <span className="hidden sm:inline">Manage Labels</span>
                    <span className="sm:hidden">Labels</span>
                  </button>
                  <button
                    onClick={() => navigate('/admin/ocr-settings')}
                    className={`px-3 sm:px-4 py-1.5 sm:py-2 bg-teal-600 text-white rounded-lg font-medium hover:bg-teal-700 ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap`}
                    title="Configure OCR extraction settings for job numbers and types"
                  >
                    <span className="hidden sm:inline">OCR Settings</span>
                    <span className="sm:hidden">OCR</span>
                  </button>
                </>
              )}
              {!editMode && (
                <button
                  onClick={handleUploadToPending}
                  disabled={editLock !== null}
                  className={`px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg font-medium ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap ${
                    editLock !== null
                      ? 'bg-gray-400 text-gray-200 cursor-not-allowed'
                      : 'bg-green-600 text-white hover:bg-green-700'
                  }`}
                  title={editLock !== null ? 'Upload disabled while another admin is in edit mode' : 'Upload PDFs to pending section'}
                >
                  <span className="hidden sm:inline">Upload to Pending</span>
                  <span className="sm:hidden">Upload</span>
                </button>
              )}
              <button
                onClick={() => setShowAlertModal(true)}
                className={`px-3 sm:px-4 py-1.5 sm:py-2 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 ${!isTransitioning ? 'transition-colors' : ''} text-sm whitespace-nowrap`}
              >
                <span className="hidden sm:inline">Send Alert</span>
                <span className="sm:hidden">Alert</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main
        className={(viewMode === 'grid' || isClosingSlideshow) ? 'max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8 relative z-10' : 'w-full relative z-10'}
        style={{
          // Only apply transform in grid mode - transform creates stacking context that breaks position:fixed in slideshow
          ...((viewMode === 'grid' || isClosingSlideshow) && {
            transform: 'translateZ(0)',
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden'
          })
        }}
      >
        {isAuthenticated && editMode ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
          >
            {editMode && (
              <div className={`mb-4 bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 rounded-lg p-3 sm:p-4 ${!isTransitioning ? 'transition-colors' : ''}`}>
                <p className={`text-blue-800 dark:text-blue-200 text-xs sm:text-sm ${!isTransitioning ? 'transition-colors' : ''}`}>
                  <span className="hidden sm:inline">Drag and drop PDFs to reorder them. Click the tag icon to manage labels. Click the X to delete. Click the + button on empty slots to add placeholders.</span>
                  <span className="sm:hidden">Drag to reorder • Tag icon for labels • X to delete • + for placeholders</span>
                  {hasUnsavedChanges && <strong className="block sm:inline sm:ml-2 mt-1 sm:mt-0">Unsaved position changes.</strong>}
                </p>
              </div>
            )}

            {/* Pending Section - Only visible to admins */}
            <PendingSection
              pdfs={editMode ? workingPendingPdfs : pendingPdfs}
              onMovePdfToBoard={editMode ? handleMovePdfToBoard : null}
              onMoveAllPdfsToBoard={editMode ? handleMoveAllPdfsToBoard : null}
              onDelete={editMode ? handleDelete : null}
              onUploadToPending={handleUploadToPending}
              editMode={editMode}
              onMetadataUpdate={handleMetadataUpdate}
            />

            {gridContent()}

            {/* Delivery Board Section */}
            <div className="mt-8">
              <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-4 transition-colors">
                Jobs Pending Delivery
              </h2>
              {deliveryBoardContent()}
            </div>
          </DndContext>
        ) : (
          <>
            {/* Pending Section - Visible to admins even when not in edit mode */}
            {isAuthenticated && pendingPdfs.length > 0 && (
              <PendingSection
                pdfs={pendingPdfs}
                onMovePdfToBoard={null}
                onMoveAllPdfsToBoard={null}
                onDelete={null}
                onUploadToPending={handleUploadToPending}
                editMode={false}
              />
            )}

            {pdfs.length === 0 ? (
              <div className="text-center py-20">
                <p className={`text-xl text-gray-600 dark:text-gray-400 ${!isTransitioning ? 'transition-colors' : ''}`}>No job postings available</p>
              </div>
            ) : (
              <>
                {/* Grid is always loaded, kept in layout for smooth animations */}
                <div
                  className={viewMode === 'slideshow' && !isClosingSlideshow ? 'opacity-0 pointer-events-none' : 'opacity-100'}
                  style={{
                    transition: isClosingSlideshow ? 'none' : 'opacity 0.3s ease-in-out',
                    // Hardware acceleration for smoother opacity transitions
                    transform: 'translate3d(0, 0, 0)',
                    willChange: viewMode === 'slideshow' ? 'opacity' : 'auto',
                  }}
                >
                  {gridContent()}

                  {/* Delivery Board Section */}
                  <div className="mt-8">
                    <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-4 transition-colors">
                      Jobs Pending Delivery
                    </h2>
                    {deliveryBoardContent()}
                  </div>
                </div>

                {/* Show slideshow when in slideshow mode, or when closing (overlay on top) */}
                {(viewMode === 'slideshow' || isClosingSlideshow) && (() => {
                  // Use filtered pdfs (no nulls/undefined) for consistent indexing
                  const displayPdfs = pdfs.filter(p => p);
                  return (
                    <SlideShowView
                      pdfs={displayPdfs}
                      initialIndex={selectedPdf ? displayPdfs.findIndex(p => p.id === selectedPdf.id) : 0}
                      onClose={handleInitiateClose}
                      enteredViaClick={selectedPdf !== null}
                      isClosing={isClosingSlideshow}
                      onAnimationComplete={handleSlideshowAnimationComplete}
                      originRect={originRect}
                      onIndexChange={setCurrentSlideshowIndex}
                      currentSlideshowIndex={currentSlideshowIndex}
                      aspectWidth={settings.aspect_ratio_width}
                      aspectHeight={settings.aspect_ratio_height}
                    />
                  );
                })()}
              </>
            )}
          </>
        )}
      </main>

      {/* Modals - Only available to admins */}
      {isAuthenticated && (
        <>
          {showUpload && (
            <UploadModal
              onClose={() => {
                setShowUpload(false);
                setUploadTargetPosition(null);
                setUploadToPending(true);
                setUploadTargetBoard(0);
                setSkipOcr(false);
              }}
              onSuccess={handleUploadSuccess}
              targetPosition={uploadTargetPosition}
              uploadToPending={uploadToPending}
              skipOcr={skipOcr}
              boardSection={uploadTargetBoard}
            />
          )}

          {showSettings && (
            <SettingsModal
              settings={settings}
              onClose={() => setShowSettings(false)}
              onSave={handleSettingsSave}
            />
          )}

          {showLabelModal && selectedPdfForLabels && (
            <LabelModal
              pdf={selectedPdfForLabels}
              onClose={() => {
                setShowLabelModal(false);
                setSelectedPdfForLabels(null);
              }}
              onSuccess={handleLabelSuccess}
            />
          )}

          {showLabelManagement && (
            <LabelManagementModal
              onClose={() => setShowLabelManagement(false)}
              onUpdate={loadData}
            />
          )}

          {showPlaceholderEdit && selectedPlaceholder && (
            <PlaceholderEditModal
              placeholder={selectedPlaceholder}
              onClose={() => {
                setShowPlaceholderEdit(false);
                setSelectedPlaceholder(null);
              }}
              onSave={handleSavePlaceholder}
            />
          )}

          {showAlertModal && (
            <AlertModal
              isOpen={showAlertModal}
              onClose={() => setShowAlertModal(false)}
            />
          )}
        </>
      )}

      {/* Delivery Schedule Modal - Available to all users */}
      {showDeliverySchedule && (
        <DeliveryScheduleModal
          onClose={() => setShowDeliverySchedule(false)}
          isAdmin={isAuthenticated}
          schedule={deliverySchedule}
          onScheduleUpdate={setDeliverySchedule}
        />
      )}

      {/* Confirmation Dialog */}
      <ConfirmModal
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog({ isOpen: false, title: '', message: '', onConfirm: null })}
        confirmText="Confirm"
        confirmStyle="danger"
      />
    </div>
  );
}

export default HomePage;
