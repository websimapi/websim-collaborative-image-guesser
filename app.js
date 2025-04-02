const { useState, useEffect, useRef, useSyncExternalStore } = React;

// Initialize WebsimSocket
const room = new WebsimSocket();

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

    // --- Database synchronization ---
    const gameStates = useSyncExternalStore(
        room.collection('gameState_v1').subscribe,
        room.collection('gameState_v1').getList
    );
    const strokes = useSyncExternalStore(
        room.collection('stroke_v1').subscribe,
        room.collection('stroke_v1').getList
    );

    useEffect(() => {
        websim.runtime.whoami().then(user => setMyUsername(user.username));
        websim.getCreatedBy().then(creator => setCreatorUsername(creator.username));
    }, []);

    // Get the latest game state or create one if none exists and user is the creator
    useEffect(() => {
        if (!myUsername || !creatorUsername) return; // Wait for usernames

        const latestGameState = gameStates.length > 0 ? gameStates[0] : null; // getList returns newest first

        if (latestGameState) {
            // Ensure status is valid, handle potential migration or reset if needed
            if (!['playing', 'scoring', 'finished'].includes(latestGameState.status)) {
                console.warn("Invalid game status found:", latestGameState.status, "Resetting to finished.");
                // Optionally update the invalid state in DB, or just handle locally
                setGameState({...latestGameState, status: 'finished'});
            } else {
                setGameState(latestGameState);
            }
        } else if (myUsername === creatorUsername) {
            // Only the creator can start a new game
            console.log("Creating new game state...");
            generateNewTargetImageAndStartGame();
        } else {
            console.log("Waiting for creator to start the game...");
            // Non-creators wait
        }
    }, [gameStates, myUsername, creatorUsername]);

    // Update local 'hasDrawn' state based on strokes and current game
    useEffect(() => {
        if (!gameState || !myUsername) return;
        // Ensure strokes are properly filtered for the *current* game ID
        const userStrokesInCurrentGame = strokes.filter(s => s.gameId === gameState.id && s.username === myUsername);
        setHasDrawn(userStrokesInCurrentGame.length > 0);
    }, [strokes, gameState, myUsername]);

    // Draw strokes from database onto canvas
    useEffect(() => {
        // Ensure canvas exists and game state exists before drawing
        if (!drawingCanvasRef.current || !gameState) {
            // If game state is null but canvas exists, clear it
            if (drawingCanvasRef.current) {
                const canvas = drawingCanvasRef.current;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                }
            }
            return;
        };

        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            console.error("Failed to get 2D context for drawing canvas.");
            return;
        }

        ctx.clearRect(0, 0, canvas.width, canvas.height); // Clear canvas

        // Filter strokes for the current game ID
        const gameStrokes = strokes.filter(s => s.gameId === gameState.id);

        gameStrokes.forEach(stroke => {
            // Add defensive checks for stroke data
            if (stroke && stroke.points && stroke.color && stroke.size) {
                drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
            } else {
                console.warn("Skipping malformed stroke:", stroke);
            }
        });

    }, [strokes, gameState]); // Redraw when strokes or game state changes

    // Draw reference image
    useEffect(() => {
        // Guard clause: Ensure canvas ref, gameState, and targetImageUrl exist
        if (!referenceCanvasRef.current || !gameState || !gameState.targetImageUrl) {
            // If canvas exists but no image URL, clear the canvas
            if (referenceCanvasRef.current) {
                const canvas = referenceCanvasRef.current;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                }
            }
            return;
        }

        const canvas = referenceCanvasRef.current;
        const ctx = canvas.getContext('2d');

        // Guard clause: Ensure context was successfully created
        if (!ctx) {
            console.error("Failed to get 2D context for reference canvas.");
            return;
        }

        const img = new Image();
        img.crossOrigin = "anonymous"; // Allow loading cross-origin images if needed

        // Store the URL that this effect instance is trying to load
        const imageUrlToLoad = gameState.targetImageUrl;

        img.onload = () => {
            // --- Robustness checks inside the async callback ---
            // 1. Check if the canvas ref is still valid (component might have unmounted)
            if (!referenceCanvasRef.current) {
                console.warn("Reference canvas ref missing when image onload fired.");
                return;
            }
            const currentCanvas = referenceCanvasRef.current;

            // 2. Check if the game state still exists and if the URL hasn't changed
            //    (The effect should re-run if URL changes, but this adds safety)
            if (!gameState || gameState.targetImageUrl !== imageUrlToLoad) {
                console.warn("Game state or target URL changed while image was loading.");
                return;
            }

            // 3. Get context again, in case it became invalid
            const currentCtx = currentCanvas.getContext('2d');
            if (!currentCtx) {
                console.warn("Failed to get reference canvas context inside onload.");
                return;
            }

            // If all checks pass, clear and draw the image
            try {
                currentCtx.clearRect(0, 0, currentCanvas.width, currentCanvas.height);
                currentCtx.drawImage(img, 0, 0, currentCanvas.width, currentCanvas.height);
            } catch (error) {
                console.error("Error drawing reference image in onload:", error);
            }
        };

        img.onerror = (error) => {
            console.error(`Error loading reference image: ${imageUrlToLoad}`, error);
            // Optionally clear the canvas on error
            if (referenceCanvasRef.current) {
                const errorCanvas = referenceCanvasRef.current;
                const errorCtx = errorCanvas.getContext('2d');
                if (errorCtx) {
                    errorCtx.clearRect(0, 0, errorCanvas.width, errorCanvas.height);
                    // Maybe draw an error message?
                    // errorCtx.font = "16px sans-serif";
                    // errorCtx.fillStyle = "red";
                    // errorCtx.textAlign = "center";
                    // errorCtx.fillText("Error loading image", errorCanvas.width / 2, errorCanvas.height / 2);
                }
            }
        };

        // Basic check if the URL looks like a URL before setting src
        if (typeof imageUrlToLoad === 'string' && (imageUrlToLoad.startsWith('http') || imageUrlToLoad.startsWith('data:'))) {
            img.src = imageUrlToLoad;
        } else {
            console.error("Invalid targetImageUrl:", imageUrlToLoad);
            // Clear canvas if URL is invalid
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }

        // Cleanup function: Remove handlers and try to cancel image load on unmount/re-run
        return () => {
            // console.log("Cleaning up reference image effect for URL:", imageUrlToLoad);
            img.onload = null;
            img.onerror = null;
            img.src = ''; // Setting src to empty string might help cancel loading
        };
    }, [gameState?.targetImageUrl]); // Re-run ONLY when the targetImageUrl changes

    const generateNewTargetImageAndStartGame = async () => {
        console.log("Generating new target image...");
        setGameState(prev => prev ? { ...prev, status: 'loading' } : { status: 'loading' }); // Indicate loading state

        try {
            // Define a list of diverse and simple prompts
            const prompts = [
                "A red apple, cartoon style",
                "A smiling yellow sun, simple drawing",
                "A blue bird sitting on a branch, cartoon",
                "A simple green tree, child's drawing style",
                "A cute cat face, cartoon style",
                "A basic house shape, cartoon",
                "A happy cloud, simple lines",
                "A single flower with stem and leaves, cartoon",
                "A slice of pizza, cartoon style",
                "A basic car shape, side view, cartoon"
            ];
            // Select a random prompt
            const randomPrompt = prompts[Math.floor(Math.random() * prompts.length)];
            console.log("Using prompt:", randomPrompt);

            const result = await websim.imageGen({
                prompt: randomPrompt,
                width: 512,
                height: 512,
            });
            const newImageUrl = result.url;
            console.log("New target image URL:", newImageUrl);

            // Delete old strokes (fire and forget, best effort by creator)
            if (myUsername === creatorUsername) {
                console.log("Attempting to delete old strokes...");
                // Fetch only the IDs of old strokes for efficiency if possible,
                // but getList gets full objects. Filter locally.
                const allStrokes = room.collection('stroke_v1').getList();
                const oldGameId = gameState?.id; // Get ID of the game *before* creating the new one
                let deleteCount = 0;
                for (const stroke of allStrokes) {
                    // Delete strokes not associated with the *new* game we are about to create
                    // Or, more simply, if an old game existed, delete its strokes.
                    if (oldGameId && stroke.gameId === oldGameId) {
                        room.collection('stroke_v1').delete(stroke.id).catch(e => console.warn("Could not delete old stroke:", stroke.id, e));
                        deleteCount++;
                    } else if (!oldGameId) {
                        // If no previous game state, maybe delete orphaned strokes? Risky.
                        // Safest is to only delete strokes from the known previous game ID.
                    }
                }
                console.log(`Attempted deletion of ${deleteCount} strokes from game ${oldGameId}`);
            }

            const newGameState = {
                targetImageUrl: newImageUrl,
                strokeCount: 0,
                status: 'playing', // playing, scoring, finished
                score: null, // Will be set after scoring
                contributors: {} // { username: true }
            };

            // Delete previous game state if it exists (only creator should do this ideally)
            if (gameState && myUsername === creatorUsername) {
                try {
                    await room.collection('gameState_v1').delete(gameState.id);
                    console.log("Deleted previous game state:", gameState.id);
                } catch(e) {
                    console.warn("Could not delete previous game state:", gameState.id, e);
                }
            }

            // Create the new game state
            const createdGameState = await room.collection('gameState_v1').create(newGameState);
            // No need to call setGameState here, the useSyncExternalStore hook will update it
            // setGameState(createdGameState); // This would cause a race condition / redundant update
            setHasDrawn(false); // Reset drawing status for the new game
            console.log("New game started with ID:", createdGameState.id);

        } catch (error) {
            console.error("Error generating image or starting game:", error);
            // Revert loading state or set to finished on error
            setGameState(prev => prev ? { ...prev, status: 'finished' } : null);
            // Handle error appropriately, maybe show a message to the user
        }
    };

    const drawStrokeOnCanvas = (ctx, points, color, size) => {
        // Add checks for valid input
        if (!ctx || !points || points.length < 1) return; // Allow single points for initial move
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Only loop if there are more points to draw lines to
        if (points.length > 1) {
            for (let i = 1; i < points.length; i++) {
                // Ensure point has x and y
                if (points[i] && typeof points[i].x === 'number' && typeof points[i].y === 'number') {
                    ctx.lineTo(points[i].x, points[i].y);
                } else {
                    console.warn("Skipping invalid point in stroke:", points[i]);
                }
            }
            ctx.stroke(); // Stroke the path after defining lines
        } else {
            // If only one point, draw a small circle/dot
            // This handles the case where a user just clicks
            ctx.fillStyle = color;
            ctx.arc(points[0].x, points[0].y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        }
    };

    const startDrawing = (e) => {
        if (hasDrawn || gameState?.status !== 'playing' || !drawingCanvasRef.current) return;
        e.preventDefault(); // Prevent default actions like text selection or scrolling
        const pos = getMousePos(drawingCanvasRef.current, e.nativeEvent); // Use nativeEvent for position calculation
        if (!pos) return; // Exit if position couldn't be determined

        setIsDrawing(true);
        setLastPos(pos);
        currentStrokePoints.current = [pos]; // Start new stroke points array

        // Draw the starting dot immediately
        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            drawStrokeOnCanvas(ctx, [pos], brushColor, brushSize);
        }
    };

    const draw = (e) => {
        if (!isDrawing || hasDrawn || gameState?.status !== 'playing' || !drawingCanvasRef.current) return;
        e.preventDefault(); // Prevent default actions during move
        const canvas = drawingCanvasRef.current;
        const ctx = canvas.getContext('2d');
        const pos = getMousePos(canvas, e.nativeEvent); // Use nativeEvent
        if (!pos || !lastPos) return; // Need current and last position

        // Check if position has actually changed to avoid redundant points
        if (pos.x === lastPos.x && pos.y === lastPos.y) {
            return;
        }

        // Draw locally immediately for responsiveness
        if (ctx) {
            // Pass only the segment to draw for immediate feedback
            drawStrokeOnCanvas(ctx, [lastPos, pos], brushColor, brushSize);
        } else {
            console.warn("No context available during draw move");
            return; // Don't proceed if context is lost
        }

        setLastPos(pos);
        currentStrokePoints.current.push(pos); // Add point to current stroke
    };

    const stopDrawing = async () => {
        // Ensure we were actually drawing and the game is in the right state
        if (!isDrawing || !gameState || gameState.status !== 'playing') {
            setIsDrawing(false); // Ensure isDrawing is reset even if we bail early
            return;
        }

        // Reset drawing state immediately
        setIsDrawing(false);
        setLastPos(null);

        // Check if the stroke is valid (at least one point)
        if (currentStrokePoints.current.length < 1) {
            console.log("Stroke has no points, not saving.");
            currentStrokePoints.current = []; // Reset points array
            // No need to redraw canvas here, as nothing was permanently drawn yet
            return; // Don't save if no points
        }

        // Prevent further drawing *locally* for this round immediately.
        // The `hasDrawn` state will be updated based on DB sync later,
        // but this prevents double-clicks/fast interactions locally.
        // Consider if this immediate local block is desired, or rely purely on DB sync.
        // For now, let's set it optimistically.
        setHasDrawn(true);

        const strokeData = {
            gameId: gameState.id,
            points: currentStrokePoints.current,
            color: brushColor,
            size: brushSize,
        };

        // Clear the local points array *after* capturing it for saving
        const pointsToSave = [...currentStrokePoints.current]; // Make a copy
        currentStrokePoints.current = []; // Reset for next potential draw (if allowed)

        console.log("Saving stroke with points:", pointsToSave.length);

        try {
            // Persist the stroke
            const savedStroke = await room.collection('stroke_v1').create(strokeData);
            console.log("Stroke saved with ID:", savedStroke.id);

            // --- Game State Update Logic ---
            // It's better to fetch the latest game state *before* updating
            // to avoid race conditions if multiple users finish drawing simultaneously.
            // However, useSyncExternalStore should provide the latest state already.
            // Let's trust the current `gameState` object is reasonably up-to-date.

            const currentStrokeCount = strokes.filter(s => s.gameId === gameState.id).length;
            const newStrokeCount = currentStrokeCount + 1; // Calculate based on potentially updated strokes list + 1 for the one just saved

            console.log(`Stroke count: ${newStrokeCount} / 10 (calculated from current strokes + 1)`);

            // Update contributors - ensure username is valid
            const updatedContributors = myUsername ? { ...gameState.contributors, [myUsername]: true } : gameState.contributors;

            if (newStrokeCount >= 10) { // Check if this stroke reaches the limit (e.g., 10)
                console.log("Stroke limit reached. Updating game state to scoring...");
                await room.collection('gameState_v1').update(gameState.id, {
                    // strokeCount: newStrokeCount, // strokeCount might not be needed if we derive from strokes length
                    status: 'scoring',
                    contributors: updatedContributors
                });
                // Scoring will be triggered by the effect watching gameState status change to 'scoring'
                // scoreDrawing(); // Don't call directly, let the effect handle it
            } else {
                console.log("Updating game state contributors (stroke count derived)");
                // Just update contributors, status remains 'playing'
                await room.collection('gameState_v1').update(gameState.id, {
                    contributors: updatedContributors
                    // strokeCount: newStrokeCount, // Optionally keep count in sync
                });
            }
        } catch (error) {
            console.error("Error saving stroke or updating game state:", error);
            // If saving failed, allow the user to draw again
            setHasDrawn(false);

            // --- Important: Revert the optimistically drawn stroke ---
            // Redraw the canvas based *only* on strokes confirmed in the database
            if (drawingCanvasRef.current) {
                const canvas = drawingCanvasRef.current;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                    // Use the 'strokes' state variable which comes from the database
                    const confirmedStrokes = strokes.filter(s => s.gameId === gameState.id);
                    confirmedStrokes.forEach(stroke => {
                        if (stroke && stroke.points && stroke.color && stroke.size) {
                            drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                        }
                    });
                    console.log("Redrew canvas after stroke save failure.");
                }
            }
        }
        // No finally block needed for currentStrokePoints reset, moved earlier
    };

    // Effect to trigger scoring when game status changes to 'scoring'
    useEffect(() => {
        // Only run scoreDrawing if the current user is the creator AND the status is 'scoring'
        // This prevents multiple users potentially triggering the scoring LLM call.
        // Alternatively, any user could trigger it, but ensure it only runs once.
        // A simple way is to have the game state transition from 'scoring' to 'finished'
        // only once the score is successfully recorded.
        if (gameState?.status === 'scoring' && myUsername === creatorUsername) {
            console.log("Game status is 'scoring', creator is triggering score calculation.");
            scoreDrawing();
        } else if (gameState?.status === 'scoring') {
            console.log("Game status is 'scoring', waiting for creator to calculate score.");
        }
    }, [gameState?.status, myUsername, creatorUsername]);

    const scoreDrawing = async () => {
        // Guard clauses: Ensure drawing canvas, game state, and correct status
        if (!drawingCanvasRef.current || !gameState || gameState.status !== 'scoring' || !gameState.targetImageUrl) {
            console.warn("scoreDrawing called but conditions not met.", {
                hasCanvas: !!drawingCanvasRef.current,
                hasGameState: !!gameState,
                status: gameState?.status,
                hasImageUrl: !!gameState?.targetImageUrl
            });
            return;
        }
        console.log("Starting scoring process for game:", gameState.id);

        try {
            const drawingCanvas = drawingCanvasRef.current;
            // Ensure canvas has content before getting data URL
            if (drawingCanvas.width === 0 || drawingCanvas.height === 0) {
                throw new Error("Canvas has zero dimensions.");
            }

            // It might be prudent to redraw the canvas from strokes JUST before scoring
            // to ensure it reflects the final state accurately.
            const ctx = drawingCanvas.getContext('2d');
            if (!ctx) throw new Error("Could not get drawing context for scoring.");
            ctx.clearRect(0, 0, drawingCanvas.width, drawingCanvas.height);
            const finalStrokes = strokes.filter(s => s.gameId === gameState.id);
            finalStrokes.forEach(stroke => {
                if (stroke && stroke.points && stroke.color && stroke.size) {
                    drawStrokeOnCanvas(ctx, stroke.points, stroke.color, stroke.size);
                }
            });
            console.log(`Redrew ${finalStrokes.length} strokes before scoring.`);

            const drawingDataUrl = drawingCanvas.toDataURL('image/png'); // Specify format
            if (!drawingDataUrl || drawingDataUrl === 'data:,') {
                throw new Error("Failed to get valid data URL from drawing canvas.");
            }

            console.log("Sending images to LLM for comparison...");
            // console.log("Target Image URL:", gameState.targetImageUrl);
            // console.log("Drawing Data URL:", drawingDataUrl.substring(0, 100) + "..."); // Log snippet

            // Use LLM to compare images
            const completion = await websim.chat.completions.create({
                messages: [
                    {
                        role: "system",
                        content: `Compare the two images provided by the user. The first is the target image, the second is a collaborative drawing attempting to copy the first image using only 10 brush strokes. Evaluate the similarity based on shapes, colors, and overall composition. Provide a similarity score between 0 (no similarity) and 100 (identical). Respond ONLY with a JSON object containing the score, like this: {"score": number}`
                    },
                    {
                        role: "user",
                        content: [
                            { type: "text", text: "Target Image:" },
                            { type: "image_url", image_url: { url: gameState.targetImageUrl } }, // Use the confirmed URL
                            { type: "text", text: "User Drawing:" },
                            { type: "image_url", image_url: { url: drawingDataUrl } },
                        ],
                    },
                ],
                json: true, // Expect JSON output
            });

            let score = 0; // Default score
            try {
                const result = JSON.parse(completion.content);
                // Validate the score format
                if (typeof result.score === 'number' && result.score >= 0 && result.score <= 100) {
                    score = Math.round(result.score); // Ensure integer score
                    console.log("LLM Score received:", score);
                } else {
                    console.warn("LLM returned invalid score format:", result);
                    throw new Error("Invalid score format from LLM"); // Treat as error
                }
            } catch (parseError) {
                console.error("Error parsing LLM response or invalid score:", parseError, completion.content);
                // Decide how to handle - use default score 0, or re-throw/handle differently
                // For now, we'll proceed to update status but maybe keep score null? Or set to 0? Let's set to 0.
                score = 0; // Indicate failure with a score of 0
                // Optionally re-throw if scoring MUST succeed: throw parseError;
            }

            // Update game state with the score and set status to finished
            await room.collection('gameState_v1').update(gameState.id, {
                score: score,
                status: 'finished'
            });
            console.log("Game state updated to 'finished' with score:", score);

            // Award points (future enhancement):
            // Could create 'scoreRecord' entries for each contributor.
            // const contributors = Object.keys(gameState.contributors || {});
            // for (const user of contributors) {
            //    await room.collection('playerScore_v1').create({ userId: user, gameId: gameState.id, scoreAwarded: score });
            // }

        } catch (error) {
            console.error("Error during scoring:", error);
            // If scoring fails critically, revert status back to 'playing' or maybe a new 'error' state?
            // Reverting to 'playing' might allow infinite retries if the error persists.
            // Let's try reverting to 'playing' but log the error clearly.
            try {
                // Check if gameState still exists before trying to update
                const currentGameState = room.collection('gameState_v1').getList().find(g => g.id === gameState.id);
                if (currentGameState && currentGameState.status === 'scoring') {
                    await room.collection('gameState_v1').update(gameState.id, { status: 'playing' }); // Revert status on error
                    console.warn("Scoring failed, reverting game status to 'playing'. Please check logs.");
                } else {
                    console.warn("Scoring failed, but game state was no longer 'scoring'. No status change made.");
                }
            } catch (updateError) {
                console.error("Failed to revert game status after scoring error:", updateError);
            }
        }
    };

    const getMousePos = (canvas, evt) => {
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        // Use changedTouches for touch events, fall back to clientX/Y for mouse
        const touch = evt.changedTouches ? evt.changedTouches[0] : null;
        const clientX = touch ? touch.clientX : evt.clientX;
        const clientY = touch ? touch.clientY : evt.clientY;

        // Check if clientX/Y are valid numbers
        if (typeof clientX !== 'number' || typeof clientY !== 'number') {
            console.warn("Could not get valid client coordinates from event", evt);
            return null;
        }

        return {
            x: clientX - rect.left,
            y: clientY - rect.top
        };
    };

    // Event listeners setup using refs to handlers to avoid stale closures
    const isDrawingRef = useRef(isDrawing);
    useEffect(() => { isDrawingRef.current = isDrawing }, [isDrawing]);
    const hasDrawnRef = useRef(hasDrawn);
    useEffect(() => { hasDrawnRef.current = hasDrawn }, [hasDrawn]);
    const gameStateRef = useRef(gameState);
    useEffect(() => { gameStateRef.current = gameState }, [gameState]);
    // Brush color/size don't strictly need refs if start/draw/stop read directly from state

    useEffect(() => {
        const canvas = drawingCanvasRef.current;
        if (!canvas) return;

        const handleStart = (e) => {
            // Read latest state from refs inside handler
            if (!hasDrawnRef.current && gameStateRef.current?.status === 'playing') {
                startDrawing(e);
            }
        };
        const handleMove = (e) => {
            // Read latest state from refs inside handler
            if (isDrawingRef.current && !hasDrawnRef.current && gameStateRef.current?.status === 'playing') {
                draw(e);
            }
        };
        const handleEnd = (e) => {
            // Read latest state from refs inside handler
            if (isDrawingRef.current) { // Check if we were drawing before stopping
                stopDrawing(e); // stopDrawing has its own internal state checks
            }
        };
        const handleCancel = (e) => {
            if (isDrawingRef.current) {
                // Treat cancel like end, attempt to save stroke
                console.log("Touch cancelled, stopping drawing.");
                stopDrawing(e);
            }
        }

        // Use passive: false to allow preventDefault()
        const options = { passive: false };

        // Mouse events
        canvas.addEventListener('mousedown', handleStart, options);
        canvas.addEventListener('mousemove', handleMove, options);
        window.addEventListener('mouseup', handleEnd); // Listen on window for mouseup outside canvas
        // canvas.addEventListener('mouseleave', handleEnd); // Stop drawing if mouse leaves canvas - maybe unwanted? Let mouseup handle it.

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
            // canvas.removeEventListener('mouseleave', handleEnd);

            canvas.removeEventListener('touchstart', handleStart, options);
            canvas.removeEventListener('touchmove', handleMove, options);
            canvas.removeEventListener('touchend', handleEnd, options);
            canvas.removeEventListener('touchcancel', handleCancel, options);
        };
        // Dependencies: Re-attach listeners only if canvas ref changes.
        // Handlers now use refs internally to access latest state.
    }, [drawingCanvasRef]);

    const handleNewGameClick = () => {
        // Only creator can start, and only if game is finished or non-existent
        if (myUsername === creatorUsername && (!gameState || gameState?.status === 'finished' || gameState?.status === 'loading')) {
            generateNewTargetImageAndStartGame();
        }
    }

    // Derived state for rendering logic
    const isLoading = !gameState && myUsername && myUsername !== creatorUsername && creatorUsername; // Non-creator waiting for host
    const isGameLoading = gameState?.status === 'loading'; // Game assets being loaded
    const canDraw = gameState?.status === 'playing' && !hasDrawn;
    const isMyTurn = gameState?.status === 'playing' && !hasDrawn;
    const hasAlreadyDrawn = gameState?.status === 'playing' && hasDrawn;
    const isGameOver = gameState?.status === 'finished';
    const isScoring = gameState?.status === 'scoring';
    const canStartNewGame = myUsername === creatorUsername && (!gameState || isGameOver);

    // Calculate stroke count based on synced strokes for the current game
    const currentStrokeCount = gameState ? strokes.filter(s => s.gameId === gameState.id).length : 0;

    return (
        <div className="flex flex-col items-center p-4 max-w-3xl mx-auto">
            <h1 className="text-3xl font-bold mb-4 text-gray-800">Collaborative Image Copy</h1>
            <p className="text-sm text-gray-600 mb-4">Each user gets one stroke to help copy the target image. Game ends after 10 strokes.</p>

            {isLoading && (
                <p className="text-xl text-gray-600 my-10">Waiting for the host ({creatorUsername || '...'}) to start the game...</p>
            )}
            {isGameLoading && (
                <p className="text-xl text-blue-600 my-10 animate-pulse">Starting new game, generating image...</p>
            )}

            {gameState && !isGameLoading && (
                <>
                    <p className="text-lg mb-2 font-medium text-gray-700">Strokes: {currentStrokeCount} / 10</p>
                    {isScoring && <p className="text-xl font-semibold text-blue-600 animate-pulse my-4">Comparing images, calculating score...</p>}
                    {isGameOver && (
                        <div className="text-center mb-4 p-6 bg-green-50 border border-green-300 rounded-lg shadow-md w-full max-w-md">
                            <p className="text-2xl font-bold text-green-700">Round Over!</p>
                            <p className="text-3xl font-semibold my-2">Score: {gameState.score !== null ? gameState.score : 'N/A'}</p>
                            <p className="mt-3 text-md text-gray-600">Contributors:</p>
                            <div className="flex flex-wrap justify-center gap-2 mt-1">
                                {Object.keys(gameState.contributors || {}).length > 0 ? (
                                    Object.keys(gameState.contributors).map(username => (
                                        <span key={username} className="inline-flex items-center bg-gray-200 rounded-full px-3 py-1 text-sm font-medium text-gray-700">
                                            <img src={`https://images.websim.ai/avatar/${username}`} alt={username} className="w-4 h-4 rounded-full mr-1.5" />
                                            {username}
                                        </span>
                                    ))
                                ) : (
                                    <span className="text-gray-500 italic">No contributions recorded.</span>
                                )}
                            </div>

                            {canStartNewGame && (
                                <button
                                    onClick={handleNewGameClick}
                                    className="mt-6 px-6 py-2 bg-blue-500 text-white rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-opacity-50 transition duration-150 ease-in-out"
                                >
                                    Start New Round
                                </button>
                            )}
                            {!canStartNewGame && myUsername !== creatorUsername && (
                                <p className="mt-6 text-gray-500">Waiting for the host ({creatorUsername || '...'}) to start a new round.</p>
                            )}
                        </div>
                    )}

                    <div className={`canvas-container bg-white shadow-lg rounded-md overflow-hidden ${isGameOver ? 'border-4 border-green-500' : 'border border-gray-300'}`}>
                        {/* Reference Image Canvas (conditionally visible) */}
                        <canvas
                            ref={referenceCanvasRef}
                            width="512"
                            height="512"
                            // Show reference faintly during play, clearly after game over
                            style={{
                                opacity: isGameOver ? 1 : 0.15,
                                zIndex: 1,
                                pointerEvents: 'none' // Ensure it doesn't interfere with drawing
                            }}
                        ></canvas>
                        {/* Drawing Canvas */}
                        <canvas
                            ref={drawingCanvasRef}
                            width="512"
                            height="512"
                            className={`${canDraw ? 'cursor-crosshair' : 'cursor-not-allowed'}`}
                            style={{
                                zIndex: 2,
                                touchAction: 'none', // Crucial for preventing scrolling on touch devices
                                backgroundColor: 'transparent' // Ensure drawing canvas is transparent over reference
                            }}
                        ></canvas>
                    </div>

                    {/* Controls only shown during playing state */}
                    {gameState.status === 'playing' && (
                        <div className="controls mt-4 p-4 bg-gray-100 rounded-lg shadow flex items-center justify-center space-x-4 md:space-x-6 w-full max-w-md">
                            <div className="flex items-center space-x-2">
                                <label htmlFor="brushColor" className="text-sm font-medium text-gray-700">Color:</label>
                                <input
                                    type="color"
                                    id="brushColor"
                                    value={brushColor}
                                    onChange={(e) => setBrushColor(e.target.value)}
                                    disabled={!canDraw}
                                    className="w-8 h-8 p-0 border rounded-md cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                                />
                            </div>
                            <div className="flex items-center space-x-2">
                                <label htmlFor="brushSize" className="text-sm font-medium text-gray-700">Size:</label>
                                <input
                                    type="range"
                                    id="brushSize"
                                    min="1"
                                    max="30" // Increased max size
                                    step="1"
                                    value={brushSize}
                                    onChange={(e) => setBrushSize(parseInt(e.target.value, 10))}
                                    disabled={!canDraw}
                                    className="w-24 h-5 bg-gray-200 rounded-lg appearance-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 accent-blue-500"
                                />
                                <span className="text-sm font-medium text-gray-700 w-8 text-right">{brushSize}px</span>
                            </div>
                        </div>
                    )}

                    {/* Turn indicators */}
                    {isMyTurn && <p className="text-green-600 font-semibold mt-3 text-lg animate-pulse">Your turn to draw!</p>}
                    {hasAlreadyDrawn && <p className="text-blue-600 mt-3 text-lg">You've added your stroke! Waiting for others...</p>}
                    {gameState.status === 'playing' && !isMyTurn && !hasAlreadyDrawn && <p className="text-gray-500 mt-3 text-lg">Waiting for your turn or other players...</p>}

                </>
            )}
        </div>
    );
};

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);