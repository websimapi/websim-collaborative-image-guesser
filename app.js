import React, { useState, useEffect, useRef, useSyncExternalStore, useCallback } from 'react';
import ReactDOM from 'react-dom/client';

// Initialize WebsimSocket
const room = new WebsimSocket();

// --- Define stable helper functions for useSyncExternalStore ---
// These functions wrap the WebsimSocket calls with error handling and default values.

const getGameStates = () => {
    try {
        // Use optional chaining and nullish coalescing for safety
        return room?.collection('gameState_v1')?.getList() ?? [];
    } catch (e) {
        console.error("Error calling getList for gameState_v1:", e);
        return []; // Return empty array on error
    }
};

const subscribeGameStates = (callback) => {
    try {
        const collection = room?.collection('gameState_v1');
        if (collection && typeof collection.subscribe === 'function') {
            return collection.subscribe(callback);
        } else {
            console.warn("gameState_v1 collection not available for subscription yet.");
            // Return a no-op unsubscribe function if collection or subscribe is not ready
            return () => {};
        }
    } catch (e) {
        console.error("Error calling subscribe for gameState_v1:", e);
        // Return a no-op unsubscribe function on error
        return () => {};
    }
};

const getStrokes = () => {
    try {
        return room?.collection('stroke_v1')?.getList() ?? [];
    } catch (e) {
        console.error("Error calling getList for stroke_v1:", e);
        return [];
    }
};

const subscribeStrokes = (callback) => {
    try {
        const collection = room?.collection('stroke_v1');
        if (collection && typeof collection.subscribe === 'function') {
            return collection.subscribe(callback);
        } else {
            console.warn("stroke_v1 collection not available for subscription yet.");
            return () => {};
        }
    } catch (e) {
        console.error("Error calling subscribe for stroke_v1:", e);
        return () => {};
    }
};

const App = () => {
    const [gameState, setGameState] = useState(null); // { targetImageUrl, strokes: [], score, status: 'playing' | 'scoring' | 'finished' }
    const [brushColor, setBrushColor] = useState('#000000');
    const [brushSize, setBrushSize] = useState(5);
    const [hasDrawn, setHasDrawn] = useState(false);
    const [myUsername, setMyUsername] = useState(null);
    const [creatorUsername, setCreatorUsername] = useState(null);
    const drawingCanvasRef = useRef(null);
    const referenceCanvasRef = useRef(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const [lastPos, setLastPos] = useState(null);
    const currentStrokePoints = useRef([]); // Store points for the current stroke

    // --- Database synchronization using the stable helper functions ---
    const gameStates = useSyncExternalStore(subscribeGameStates, getGameStates);
    const strokes = useSyncExternalStore(subscribeStrokes, getStrokes);

    // --- Fetch user info ---
    useEffect(() => {
        // Access websim global directly
        window.websim.runtime.whoami().then(user => setMyUsername(user.username));
        window.websim.getCreatedBy().then(creator => setCreatorUsername(creator.username));
    }, []);

    // --- Game State Management ---
    // Get the latest game state or create one if none exists and user is the creator
    useEffect(() => {
        // Wait until essential info is loaded
        if (!myUsername || !creatorUsername || !gameStates) return;

        const latestGameState = gameStates.length > 0 ? gameStates[0] : null; // getList returns newest first

        if (latestGameState) {
            // Check if the local state needs updating (prevents infinite loops)
            // Compare relevant fields, not the whole object which might have subtle differences
            if (
                !gameState || // If no local state yet
                gameState.id !== latestGameState.id ||
                gameState.status !== latestGameState.status ||
                gameState.targetImageUrl !== latestGameState.targetImageUrl ||
                gameState.score !== latestGameState.score ||
                JSON.stringify(gameState.contributors) !== JSON.stringify(latestGameState.contributors)
            ) {
                // Ensure status is valid, handle potential migration or reset if needed
                if (!['playing', 'scoring', 'finished', 'loading'].includes(latestGameState.status)) {
                    console.warn("Invalid game status found:", latestGameState.status, "Resetting to finished.");
                    // Optionally update the invalid state in DB, or just handle locally
                    setGameState({ ...latestGameState, status: 'finished' });
                } else {
                    console.log("Updating local gameState from DB:", latestGameState.id, latestGameState.status);
                    setGameState(latestGameState);
                }
            }
        } else if (myUsername === creatorUsername && !gameState) { // Only create if no local state exists
            // Only the creator can start a new game if none exists
            console.log("No existing game state found. Creator creating new game...");
            generateNewTargetImageAndStartGame();
        } else if (myUsername !== creatorUsername && !gameState) {
            console.log("Waiting for creator to start the game...");
            // Non-creators wait, display loading/waiting message (handled by render logic)
        }
    }, [gameStates, myUsername, creatorUsername, gameState]); // Keep gameState in dependency array

    // --- Update local 'hasDrawn' state based on strokes and current game ---
    useEffect(() => {
        if (!gameState || !myUsername || !strokes) return;
        // Check if the user has a stroke matching the CURRENT game ID
        const userStrokesInCurrentGame = strokes.filter(s => s.gameId === gameState.id && s.username === myUsername);
        const userHasDrawnInCurrentGame = userStrokesInCurrentGame.length > 0;
        // Update state only if it changed
        if (hasDrawn !== userHasDrawnInCurrentGame) {
            setHasDrawn(userHasDrawnInCurrentGame);
            console.log(`User ${myUsername} hasDrawn updated to: ${userHasDrawnInCurrentGame} for game ${gameState.id}`);
        }
    }, [strokes, gameState, myUsername, hasDrawn]); // Add hasDrawn to dependencies

    // --- Draw strokes from database onto canvas ---
    useEffect(() => {
        // Ensure canvas exists and game state exists before drawing
        if (!drawingCanvasRef.current) return;

        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            console.error("Failed to get 2D context for drawing canvas.");
            return;
        }

        // Always clear canvas before redraw
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        // Only draw if there's an active game state
        if (gameState && strokes) {
            // Filter strokes for the current game ID
            const gameStrokes = strokes.filter(s => s.gameId === gameState.id);
            // console.log(`Drawing ${gameStrokes.length} strokes for game ${gameState.id}`);

            gameStrokes.forEach(stroke => {
                // Add defensive checks for stroke data
                if (stroke && Array.isArray(stroke.points) && stroke.color && typeof stroke.size === 'number') {
                    drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                } else {
                    console.warn("Skipping malformed stroke:", stroke);
                }
            });
        }

    }, [strokes, gameState]); // Redraw when strokes or game state changes

    // --- Draw reference image ---
    useEffect(() => {
        if (!referenceCanvasRef.current) return;

        const canvas = referenceCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            console.error("Failed to get 2D context for reference canvas.");
            return;
        }

        // Clear canvas if no game state or image URL
        if (!gameState || !gameState.targetImageUrl) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            return;
        }

        const img = new Image();
        img.crossOrigin = "anonymous"; // Important for canvas operations if image is from another domain
        const imageUrlToLoad = gameState.targetImageUrl;
        // console.log("Attempting to load reference image:", imageUrlToLoad);

        img.onload = () => {
            // console.log("Reference image loaded successfully:", imageUrlToLoad);
            // Re-check conditions inside async callback
            if (!referenceCanvasRef.current || !gameState || gameState.targetImageUrl !== imageUrlToLoad) {
                console.warn("Conditions changed while reference image was loading. Aborting draw.");
                return;
            }
            const currentCtx = referenceCanvasRef.current.getContext('2d');
            if (!currentCtx) {
                console.warn("Reference canvas context lost before image draw.");
                return;
            }
            try {
                currentCtx.clearRect(0, 0, canvas.width, canvas.height);
                currentCtx.drawImage(img, 0, 0, canvas.width, canvas.height);
                // console.log("Reference image drawn onto canvas.");
            } catch (error) {
                console.error("Error drawing reference image:", error);
            }
        };

        img.onerror = (error) => {
            console.error(`Error loading reference image: ${imageUrlToLoad}`, error);
            if (referenceCanvasRef.current) {
                const errorCtx = referenceCanvasRef.current.getContext('2d');
                if (errorCtx) errorCtx.clearRect(0, 0, canvas.width, canvas.height);
            }
        };

        if (typeof imageUrlToLoad === 'string' && (imageUrlToLoad.startsWith('http') || imageUrlToLoad.startsWith('data:'))) {
            img.src = imageUrlToLoad;
        } else {
            console.error("Invalid targetImageUrl:", imageUrlToLoad);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }

        // Cleanup function
        return () => {
            // console.log("Cleaning up reference image effect for:", imageUrlToLoad);
            img.onload = null;
            img.onerror = null;
            img.src = ''; // Stop loading if component unmounts or URL changes
        };
    }, [gameState?.targetImageUrl]); // Dependency: only the URL

    // --- Core Game Logic Functions ---

    const generateNewTargetImageAndStartGame = useCallback(async () => {
        console.log("Generating new target image...");
        // Use functional update to avoid stale state issues, set status immediately
        setGameState(prev => ({ ...prev, status: 'loading', score: null, contributors: {}, targetImageUrl: null, id: prev?.id ?? null })); // Preserve ID briefly if needed for cleanup

        const previousGameId = gameState?.id; // Capture ID before potential async delays
        const previousStrokes = getStrokes().filter(s => s.gameId === previousGameId); // Capture strokes before they might change

        try {
            const prompts = [
                "A red apple, cartoon style", "Smiling yellow sun, simple drawing", "Blue bird on branch, cartoon",
                "Simple green tree, child's drawing", "Cute cat face, cartoon", "Basic house shape, cartoon",
                "Happy cloud, simple lines", "Single flower, cartoon", "Pizza slice, cartoon", "Basic car, side view, cartoon"
            ];
            const randomPrompt = prompts[Math.floor(Math.random() * prompts.length)];
            console.log("Using prompt:", randomPrompt);

            // Use window.websim for global access
            const result = await window.websim.imageGen({ prompt: randomPrompt, width: 512, height: 512 });
            const newImageUrl = result.url;
            console.log("New target image URL:", newImageUrl);

            const newGameStateData = {
                targetImageUrl: newImageUrl,
                status: 'playing',
                score: null,
                contributors: {}
            };

            // Create the new game state FIRST - this will trigger update via useSyncExternalStore
            const createdGameState = await room.collection('gameState_v1').create(newGameStateData);
            console.log("New game started with ID:", createdGameState.id);
            setHasDrawn(false); // Reset drawing status for the new game for the current user


            // --- Cleanup previous game data (Best effort by creator) AFTER new game is created ---
            // Perform cleanup only if we are the creator and there was a previous game
            if (myUsername === creatorUsername && previousGameId) {
                console.log(`Creator ${myUsername} attempting cleanup for previous game ${previousGameId}...`);
                // Delete old strokes associated with the previous game
                let deleteStrokePromises = [];
                for (const stroke of previousStrokes) { // Use the captured list
                    // Fire and forget deletion promises
                    deleteStrokePromises.push(
                        room.collection('stroke_v1').delete(stroke.id)
                            .catch(e => console.warn("Failed to delete old stroke:", stroke.id, e))
                    );
                }
                console.log(`Attempting deletion of ${deleteStrokePromises.length} strokes from previous game: ${previousGameId}`);
                await Promise.allSettled(deleteStrokePromises); // Wait for deletions to attempt
                console.log(`Finished stroke deletion attempts for game ${previousGameId}`);

                // Delete the previous game state itself
                try {
                    await room.collection('gameState_v1').delete(previousGameId);
                    console.log("Deleted previous game state:", previousGameId);
                } catch (e) {
                    // This might fail if another creator already deleted it or if permissions changed, log as warning
                    console.warn("Could not delete previous game state:", previousGameId, e);
                }
            }
            // --- End Cleanup ---


        } catch (error) {
            console.error("Error generating image or starting game:", error);
            // Revert loading state or set to finished on error
            // Check if a game state object actually exists before trying to update it
            setGameState(prev => {
                if (prev && prev.id) { // Only update if there's an existing game state potentially
                    // If the new game was successfully created, it will sync via useSyncExternalStore
                    // If the error happened *before* creation, revert to finished or null
                    // It's tricky; perhaps just setting to null is safest if creation fails
                    return null; // Or maybe set status to finished on the previous game if it exists?
                }
                return null; // If no game state existed, just stay null
            });
        }
        // Add dependencies for useCallback
    }, [myUsername, creatorUsername, gameState?.id]); // Depend on IDs and usernames

    const drawStrokeOnCanvas = (ctx, points, color, size) => {
        if (!ctx || !points || points.length < 1) return;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (points.length > 1) {
            for (let i = 1; i < points.length; i++) {
                if (points[i] && typeof points[i].x === 'number' && typeof points[i].y === 'number') {
                    ctx.lineTo(points[i].x, points[i].y);
                } else {
                    console.warn("Skipping invalid point in stroke:", points[i]);
                }
            }
            ctx.stroke();
        } else {
            // Draw a dot for single-point "strokes" (clicks)
            ctx.fillStyle = color;
            ctx.arc(points[0].x, points[0].y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        }
    };

    const startDrawing = useCallback((e) => {
        // Use gameState directly as it's updated by effects
        // Check gameState status directly inside the handler
        if (hasDrawn || !gameState || gameState.status !== 'playing' || !drawingCanvasRef.current) return;
        e.preventDefault(); // Prevent default touch actions like scrolling

        const pos = getMousePos(drawingCanvasRef.current, e.nativeEvent);
        if (!pos) return;

        setIsDrawing(true);
        setLastPos(pos);
        currentStrokePoints.current = [pos]; // Start new stroke points array

        // Draw the starting dot immediately on the local canvas
        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            drawStrokeOnCanvas(ctx, [pos], brushColor, brushSize);
        }
    }, [hasDrawn, gameState?.status, brushColor, brushSize]); // Dependencies for useCallback


    const draw = useCallback((e) => {
        // Check conditions including isDrawing state
        if (!isDrawing || hasDrawn || !gameState || gameState.status !== 'playing' || !drawingCanvasRef.current) return;
        e.preventDefault(); // Prevent default touch actions like scrolling

        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        const pos = getMousePos(canvas, e.nativeEvent);
        if (!pos || !lastPos) return;

        // Avoid adding point if position hasn't changed significantly (optional micro-optimization)
        // const dx = pos.x - lastPos.x;
        // const dy = pos.y - lastPos.y;
        // if (dx * dx + dy * dy < 4) return; // Threshold, adjust as needed


        // Draw the line segment locally for immediate feedback
        if (ctx) {
            drawStrokeOnCanvas(ctx, [lastPos, pos], brushColor, brushSize);
        } else {
            console.warn("No context available during draw move");
            return; // Stop if context is lost
        }

        setLastPos(pos);
        currentStrokePoints.current.push(pos); // Add current point
    }, [isDrawing, hasDrawn, gameState?.status, lastPos, brushColor, brushSize]); // Dependencies for useCallback


    const stopDrawing = useCallback(async () => {
        // Check conditions, including isDrawing state
        if (!isDrawing || !gameState || gameState.status !== 'playing') {
            if (isDrawing) setIsDrawing(false); // Ensure drawing state is reset if needed
            currentStrokePoints.current = []; // Clear any partial stroke data
            setLastPos(null);
            return;
        }

        const pointsToSave = [...currentStrokePoints.current]; // Copy points *before* resetting states

        // Reset drawing state immediately
        setIsDrawing(false);
        setLastPos(null);
        currentStrokePoints.current = []; // Reset local points buffer

        // Only proceed if there are points and user hasn't already drawn this round
        if (pointsToSave.length < 1 || hasDrawn) {
            console.log("Stroke has no points or user already drew, not saving.");
            // Optional: If a click without drag happened, the startDrawing might have drawn a dot.
            // Redraw canvas from DB state to ensure consistency if needed, but usually not necessary.
            return;
        }

        // Optimistically set hasDrawn locally to prevent immediate redraw attempts
        // The useEffect sync will confirm this later from DB state.
        setHasDrawn(true);
        console.log("Optimistically set hasDrawn = true");


        const strokeData = {
            gameId: gameState.id,
            points: pointsToSave,
            color: brushColor,
            size: brushSize,
            // username is added automatically by WebsimSocket
        };

        console.log("Saving stroke with points:", pointsToSave.length, "for game:", gameState.id);

        try {
            // Persist the stroke
            const savedStroke = await room.collection('stroke_v1').create(strokeData);
            console.log("Stroke saved with ID:", savedStroke.id, "by user:", savedStroke.username);

            // --- Check game end condition ---
            // Fetch the latest game state and strokes *after* create resolves to get the most accurate count
            // Give DB a moment to potentially update the subscribed list
            await new Promise(resolve => setTimeout(resolve, 100)); // Small delay, adjust if needed

            const updatedStrokes = getStrokes(); // Use safe getter for latest strokes
            const currentGameStrokes = updatedStrokes.filter(s => s.gameId === gameState.id);
            const currentStrokeCount = currentGameStrokes.length;
            console.log(`Stroke count after save and delay: ${currentStrokeCount} / 10`);

            // Fetch latest game state again in case contributors were updated by others concurrently
            const latestGameState = getGameStates().find(g => g.id === gameState.id);
            const currentContributors = latestGameState?.contributors || gameState.contributors || {}; // Use latest if available

            // Update contributors on the existing game state
            // Ensure myUsername is valid before adding
            const updatedContributors = myUsername
                ? { ...currentContributors, [myUsername]: true }
                : currentContributors;


            if (currentStrokeCount >= 10) {
                // Check if status is already 'scoring' or 'finished' to prevent duplicate updates
                if (latestGameState?.status === 'playing') {
                    console.log("Stroke limit reached. Updating game state to scoring...");
                    // Update status and contributors
                    await room.collection('gameState_v1').update(gameState.id, {
                        status: 'scoring',
                        contributors: updatedContributors
                    });
                } else {
                    console.log("Stroke limit reached, but game status is no longer 'playing'. No status update needed.");
                }
            } else {
                // Just update contributors if status hasn't changed by someone else
                if (latestGameState?.status === 'playing') {
                    console.log("Stroke limit not reached. Updating contributors.");
                    // Just update contributors, status remains 'playing'
                    await room.collection('gameState_v1').update(gameState.id, {
                        contributors: updatedContributors
                    });
                }
            }

        } catch (error) {
            console.error("Error saving stroke or updating game state:", error);
            // Revert optimistic UI changes if save failed
            setHasDrawn(false); // Allow user to try again? Or maybe keep it true and log error? Let's revert.
            console.log("Reverted hasDrawn = false due to error");


            // Redraw the canvas based only on strokes confirmed in the database to remove optimistic drawing
            if (drawingCanvasRef.current && gameState) {
                const canvas = drawingCanvasRef.current;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                    const confirmedStrokes = getStrokes().filter(s => s.gameId === gameState.id); // Use safe getter
                    confirmedStrokes.forEach(stroke => {
                        if (stroke && stroke.points && stroke.color && stroke.size) {
                            drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                        }
                    });
                    console.log("Redrew canvas after stroke save failure.");
                }
            }
        }
    }, [isDrawing, gameState, brushColor, brushSize, myUsername, hasDrawn]); // Dependencies for useCallback


    // --- Scoring Logic ---
    // Effect to trigger scoring when game status changes to 'scoring'
    useEffect(() => {
        // Only the creator triggers the scoring process to avoid multiple calls
        if (gameState?.status === 'scoring' && myUsername === creatorUsername) {
            console.log("Game status is 'scoring', creator triggering score calculation.");
            // Call the scoring function (defined below)
            scoreDrawing();
        } else if (gameState?.status === 'scoring') {
            console.log("Game status is 'scoring', waiting for creator to calculate score.");
            // Non-creators just wait. Render logic shows "Scoring..." message.
        }
    }, [gameState?.status, myUsername, creatorUsername]); // Add creatorUsername as dep

    // Scoring function (now separate, called by effect)
    const scoreDrawing = useCallback(async () => { // Wrap in useCallback
        // Add guards specific to this function's needs
        // Use a fresh read of the game state in case it changed slightly
        const currentGame = getGameStates().find(g => g.id === gameState?.id);

        if (!drawingCanvasRef.current || !currentGame || currentGame.status !== 'scoring' || !currentGame.targetImageUrl) {
            console.warn("scoreDrawing called but conditions not met (canvas, currentGame, status='scoring', imageUrl).", {
                hasCanvas: !!drawingCanvasRef.current,
                gameStateStatus: currentGame?.status,
                hasImageUrl: !!currentGame?.targetImageUrl,
                gameId: gameState?.id
            });
            return; // Abort scoring
        }
        console.log("Starting scoring process for game:", currentGame.id);

        try {
            const drawingCanvas = drawingCanvasRef.current;
            if (drawingCanvas.width === 0 || drawingCanvas.height === 0) {
                throw new Error("Canvas has zero dimensions.");
            }

            // Ensure canvas reflects the final state by redrawing from DB strokes
            const ctx = drawingCanvas.getContext('2d');
            if (!ctx) throw new Error("Could not get drawing context for scoring.");
            ctx.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
            const finalStrokes = getStrokes().filter(s => s.gameId === currentGame.id); // Use safe getter and current game ID
            finalStrokes.forEach(stroke => {
                if (stroke && stroke.points && stroke.color && stroke.size) {
                    drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                }
            });
            console.log(`Redrew ${finalStrokes.length} strokes before scoring.`);

            const drawingDataUrl = drawingCanvas.toDataURL('image/png');
            if (!drawingDataUrl || drawingDataUrl === 'data:,') {
                throw new Error("Failed to get valid data URL from drawing canvas.");
            }

            console.log("Sending images to LLM for comparison...");

            // LLM Call for comparison - Use window.websim
            const completion = await window.websim.chat.completions.create({
                messages: [
                    {
                        role: "system",
                        content: `Compare the target image (first) and the user drawing (second, 10 strokes). Evaluate similarity (shapes, colors, composition). Score 0-100. Respond ONLY with JSON: {"score": number}`
                    },
                    {
                        role: "user",
                        content: [
                            { type: "text", text: "Target:" },
                            { type: "image_url", image_url: { url: currentGame.targetImageUrl } },
                            { type: "text", text: "Drawing:" },
                            { type: "image_url", image_url: { url: drawingDataUrl } },
                        ],
                    },
                ],
                json: true,
            });

            let score = 0; // Default score
            try {
                const result = JSON.parse(completion.content);
                if (typeof result.score === 'number' && result.score >= 0 && result.score <= 100) {
                    score = Math.round(result.score);
                    console.log("LLM Score received:", score);
                } else {
                    console.warn("LLM returned invalid score format:", result);
                    throw new Error("Invalid score format from LLM");
                }
            } catch (parseError) {
                console.error("Error parsing LLM response or invalid score:", parseError, completion.content);
                score = 0; // Assign 0 on parse failure
            }

            // Update game state to 'finished' with the score
            // Check again if the game is still 'scoring' before updating
            const latestGameStateCheck = getGameStates().find(g => g.id === currentGame.id);
            if (latestGameStateCheck?.status === 'scoring') {
                await room.collection('gameState_v1').update(currentGame.id, {
                    score: score,
                    status: 'finished'
                });
                console.log("Game state updated to 'finished' with score:", score);
            } else {
                console.warn(`Game state was not 'scoring' (it was ${latestGameStateCheck?.status}) when trying to update score. Aborting score update.`);
            }


        } catch (error) {
            console.error("Error during scoring:", error);
            // If scoring fails critically, set status to 'finished' with score null
            try {
                // Check if gameState still exists and is 'scoring' before updating
                const currentGameStateCheck = getGameStates().find(g => g.id === gameState?.id); // Use safe getter
                if (currentGameStateCheck && currentGameStateCheck.status === 'scoring') {
                    await room.collection('gameState_v1').update(gameState.id, { status: 'finished', score: null }); // Mark as finished, score=null
                    console.warn("Scoring failed, game set to 'finished' with null score.");
                } else {
                    console.warn("Scoring failed, but game state was no longer 'scoring'. No status change made.");
                }
            } catch (updateError) {
                console.error("Failed to update game status after scoring error:", updateError);
            }
        }
    }, [gameState?.id, creatorUsername, myUsername]); // Depend on gameId, creator/my username

    // --- Helper Functions ---
    const getMousePos = (canvas, evt) => {
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        // Handle both touch and mouse events
        const touch = evt.changedTouches ? evt.changedTouches[0] : null;
        const clientX = touch ? touch.clientX : evt.clientX;
        const clientY = touch ? touch.clientY : evt.clientY;

        if (typeof clientX !== 'number' || typeof clientY !== 'number') {
            console.warn("Could not get valid client coordinates from event", evt);
            return null;
        }

        // Calculate position relative to the canvas element
        // Consider the element's scaled size vs its internal resolution
        const scaleX = canvas.width / rect.width;
        const scaleY = canvas.height / rect.height;

        return {
            x: (clientX - rect.left) * scaleX,
            y: (clientY - rect.top) * scaleY
        };
    };

    // --- Setup Event Listeners for Drawing ---
    useEffect(() => {
        const canvas = drawingCanvasRef.current;
        if (!canvas) return;

        // Use the useCallback-wrapped handlers
        const handleStart = (e) => startDrawing(e);
        const handleMove = (e) => draw(e);
        const handleEnd = (e) => stopDrawing(); // stopDrawing doesn't need the event
        const handleCancel = (e) => {
            console.log("Touch cancelled/interrupted");
            stopDrawing(); // Treat cancel like end
        }

        // `passive: false` is needed to call preventDefault inside touch handlers
        const options = { passive: false };

        // Mouse events
        canvas.addEventListener('mousedown', handleStart, options);
        canvas.addEventListener('mousemove', handleMove, options);
        // Listen for mouseup/mouseleave on window to catch drags ending outside canvas
        window.addEventListener('mouseup', handleEnd);
        window.addEventListener('mouseleave', handleEnd); // Handle mouse leaving window

        // Touch events
        canvas.addEventListener('touchstart', handleStart, options);
        canvas.addEventListener('touchmove', handleMove, options);
        canvas.addEventListener('touchend', handleEnd, options);
        canvas.addEventListener('touchcancel', handleCancel, options);

        return () => {
            // Cleanup listeners
            canvas.removeEventListener('mousedown', handleStart, options);
            canvas.removeEventListener('mousemove', handleMove, options);
            window.removeEventListener('mouseup', handleEnd);
            window.removeEventListener('mouseleave', handleEnd);

            canvas.removeEventListener('touchstart', handleStart, options);
            canvas.removeEventListener('touchmove', handleMove, options);
            canvas.removeEventListener('touchend', handleEnd, options);
            canvas.removeEventListener('touchcancel', handleCancel, options);
        };
        // Dependencies: Handlers defined with useCallback have stable references
        // if their dependencies are correct. Only need canvas ref here.
    }, [drawingCanvasRef, startDrawing, draw, stopDrawing]); // Update if handlers change (due to useCallback deps)

    // --- New Game Button Handler ---
    const handleNewGameClick = () => {
        // Get current game status right before the click action
        const currentStatus = gameState?.status;
        console.log("New Game button clicked. Current status:", currentStatus);
        // Only creator can start, and only if game is finished/null or maybe loading (to retry?)
        if (myUsername === creatorUsername && (!currentStatus || ['finished'].includes(currentStatus))) {
            console.log("Creator clicking New Game. Generating...");
            generateNewTargetImageAndStartGame();
        } else {
            console.log("New Game click ignored. Conditions not met.", { isCreator: myUsername === creatorUsername, currentStatus });
        }
    }

    // --- Render Logic ---
    // Derived state for easier conditional rendering
    const isLoading = !gameState && myUsername && creatorUsername && myUsername !== creatorUsername; // Waiting for initial game state from creator
    const isGameLoading = gameState?.status === 'loading'; // Game is being set up (image gen)
    const isGamePlaying = gameState?.status === 'playing';
    const isScoring = gameState?.status === 'scoring';
    const isGameOver = gameState?.status === 'finished';
    const canDraw = isGamePlaying && !hasDrawn; // Can the current user draw?
    const hasAlreadyDrawn = isGamePlaying && hasDrawn; // Has current user already drawn this round?
    // Can the current user start a new game? (Creator, and game is over or doesn't exist)
    const canStartNewGame = myUsername === creatorUsername && (!gameState || isGameOver);

    // Calculate stroke count based on synced strokes for the current game
    const currentStrokeCount = gameState ? getStrokes().filter(s => s.gameId === gameState.id).length : 0; // Use safe getter

    return (
        // ... existing JSX structure ...
        <div className="flex flex-col items-center p-4 max-w-3xl mx-auto">
            <h1 className="text-3xl font-bold mb-4 text-gray-800">Collaborative Image Copy</h1>
            <p className="text-sm text-gray-600 mb-4">Each user gets one stroke to help copy the target image. Game ends after 10 strokes.</p>

            {/* Loading/Waiting States */}
            {isLoading && <p className="text-xl text-gray-600 my-10">Waiting for {creatorUsername || 'host'} to start...</p>}
            {isGameLoading && <p className="text-xl text-blue-600 my-10 animate-pulse">Starting new game, generating image...</p>}

            {/* Main Game Area (only if gameState exists and not actively loading) */}
            {gameState && !isGameLoading && (
                <>
                    {/* Stroke Count */}
                    <p className="text-lg mb-2 font-medium text-gray-700">Strokes: {Math.min(currentStrokeCount, 10)} / 10</p>

                    {/* Scoring Indicator */}
                    {isScoring && <p className="text-xl font-semibold text-blue-600 animate-pulse my-4">Comparing images, calculating score...</p>}

                    {/* Game Over / Score Display */}
                    {isGameOver && (
                        <div className="text-center mb-4 p-6 bg-green-50 border border-green-300 rounded-lg shadow-md w-full max-w-md">
                            <p className="text-2xl font-bold text-green-700">Round Over!</p>
                            <p className="text-3xl font-semibold my-2">
                                Score: {gameState.score !== null ? gameState.score : <span className="text-red-500">Calculation Error</span>}
                            </p>
                            <p className="mt-3 text-md text-gray-600">Contributors:</p>
                            <div className="flex flex-wrap justify-center gap-2 mt-1">
                                {Object.keys(gameState.contributors || {}).length > 0 ? (
                                    Object.keys(gameState.contributors).map(username => (
                                        <span key={username} className="inline-flex items-center bg-gray-200 rounded-full px-3 py-1 text-sm font-medium text-gray-700">
                                            <img src={`https://images.websim.ai/avatar/${username}`} alt={username} className="w-4 h-4 rounded-full mr-1.5" loading="lazy" />
                                            {username}
                                        </span>
                                    ))
                                ) : (
                                    <span className="text-gray-500 italic">No contributions recorded.</span>
                                )}
                            </div>

                            {/* New Game Button for Creator */}
                            {canStartNewGame && (
                                <button
                                    onClick={handleNewGameClick}
                                    className="mt-6 px-6 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50 transition duration-150 ease-in-out disabled:opacity-50 disabled:cursor-not-allowed"
                                    // Optional: Disable briefly after click to prevent double-clicks
                                    // disabled={isGameLoading}
                                >
                                    Start New Round
                                </button>
                            )}
                            {/* Waiting message for non-creators */}
                            {!canStartNewGame && myUsername !== creatorUsername && (
                                <p className="mt-6 text-gray-500">Waiting for {creatorUsername || 'host'} to start a new round.</p>
                            )}
                        </div>
                    )}

                    {/* Canvas Container */}
                    <div className={`canvas-container bg-white shadow-lg rounded-md overflow-hidden border ${isGameOver ? 'border-4 border-green-500' : 'border-gray-300'}`}>
                        {/* Reference Image Canvas */}
                        <canvas
                            ref={referenceCanvasRef}
                            width="512" height="512"
                            style={{
                                opacity: (isGamePlaying || isScoring) ? 0.15 : 1, // Dim during play/scoring, full opacity otherwise
                                zIndex: 1,
                                pointerEvents: 'none', // Prevent interaction
                                position: 'absolute', top: 0, left: 0, width: '100%', height: '100%'
                            }}
                        ></canvas>

                        {/* Drawing Canvas */}
                        <canvas
                            ref={drawingCanvasRef}
                            width="512" height="512"
                            className={`${canDraw ? 'cursor-crosshair' : 'cursor-not-allowed'}`}
                            style={{
                                zIndex: 2,
                                touchAction: 'none', // Prevent scrolling on touch interaction within canvas
                                backgroundColor: 'transparent', // Allows reference image to show through
                                position: 'absolute', top: 0, left: 0, width: '100%', height: '100%'
                            }}
                            // Event listeners attached via useEffect
                        ></canvas>
                    </div>


                    {/* Controls (only shown during playing state) */}
                    {isGamePlaying && (
                        <div className="controls mt-4 p-4 bg-gray-100 rounded-lg shadow flex flex-wrap items-center justify-center gap-4 md:gap-6 w-full max-w-md">
                            <div className="flex items-center space-x-2">
                                <label htmlFor="brushColor" className="text-sm font-medium text-gray-700">Color:</label>
                                <input
                                    type="color" id="brushColor"
                                    value={brushColor} onChange={(e) => setBrushColor(e.target.value)}
                                    disabled={!canDraw} // Disable if cannot draw
                                    className="w-8 h-8 p-0 border-none rounded-md cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 appearance-none" // Simplified styling
                                    title={canDraw ? "Select brush color" : "Cannot change color now"}
                                />
                            </div>
                            <div className="flex items-center space-x-2 flex-grow min-w-[150px]">
                                <label htmlFor="brushSize" className="text-sm font-medium text-gray-700">Size:</label>
                                <input
                                    type="range" id="brushSize"
                                    min="1" max="30" step="1"
                                    value={brushSize} onChange={(e) => setBrushSize(parseInt(e.target.value, 10))}
                                    disabled={!canDraw} // Disable if cannot draw
                                    className="w-full h-2 bg-gray-300 rounded-lg appearance-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50 range-thumb:bg-blue-600" // Use Tailwind range utilities if available or custom CSS
                                    title={canDraw ? "Select brush size" : "Cannot change size now"}
                                />
                                <span className="text-sm font-medium text-gray-700 w-8 text-right">{brushSize}px</span>
                            </div>
                        </div>
                    )}

                    {/* Turn/Status Indicators */}
                    {canDraw && <p className="text-green-600 font-semibold mt-3 text-lg animate-pulse">Your turn to draw!</p>}
                    {hasAlreadyDrawn && <p className="text-blue-600 mt-3 text-lg">You've added your stroke! Waiting for others...</p>}
                    {isGamePlaying && !canDraw && !hasAlreadyDrawn && currentStrokeCount < 10 && <p className="text-gray-500 mt-3 text-lg">Waiting for other players...</p>}
                    {/* This state might be brief if scoring starts immediately */}
                    {isGamePlaying && currentStrokeCount >= 10 && <p className="text-gray-500 mt-3 text-lg">Stroke limit reached. Waiting for score calculation...</p>}

                </>
            )}
        </div>
    );
};

// --- Render the App ---
// Use the new React 18 createRoot API
const container = document.getElementById('root');
const root = ReactDOM.createRoot(container);
root.render(
    <React.StrictMode>
        <App />
    </React.StrictMode>
);