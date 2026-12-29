// core/algorithm.js
function calculateRelevanceScore(file) {
    const now = new Date().getTime();
    const lastAccessed = new Date(file.viewedByMeTime || file.modifiedTime).getTime();
    
    // Calculate days since last access (minimum 1 to avoid division by zero)
    const daysSinceAccess = Math.max(1, (now - lastAccessed) / (1000 * 3600 * 24));
    
    // Simulate an interaction count (Drive API doesn't give raw click counts, 
    // so we weight based on modifications and recent views)
    const interactionWeight = file.modifiedByMeTime ? 1.5 : 1.0; 
    
    // Gravity factor: how fast old files lose their score. 
    // Higher gravity = older files drop off faster.
    const gravity = 1.8; 
    
    // Score = (Interactions) / (Days ^ Gravity)
    let score = (100 * interactionWeight) / Math.pow(daysSinceAccess, gravity);
    
    // Boost starred items naturally
    if (file.starred) score *= 2.0;
    
    return score;
}

function sortDriveAssets(assets) {
    return assets.sort((a, b) => calculateRelevanceScore(b) - calculateRelevanceScore(a));
}