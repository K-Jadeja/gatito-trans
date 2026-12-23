/**
 * Google Apps Script for Translation
 * 
 * DEPLOYMENT INSTRUCTIONS:
 * 1. Go to https://script.google.com
 * 2. Create a new project
 * 3. Paste this code
 * 4. Click Deploy > New deployment
 * 5. Select type: Web app
 * 6. Execute as: Me
 * 7. Who has access: Anyone
 * 8. Click Deploy
 * 9. Copy the web app URL and paste it in extension/config.js as GAS_URL
 */

function doGet(e) {
  try {
    const text = e.parameter.text;
    const source = e.parameter.source || 'fr';
    const target = e.parameter.target || 'en';
    
    if (!text) {
      return ContentService.createTextOutput('');
    }
    
    const translated = LanguageApp.translate(text, source, target);
    
    return ContentService.createTextOutput(translated)
      .setMimeType(ContentService.MimeType.TEXT);
      
  } catch (error) {
    console.error('Translation error:', error);
    return ContentService.createTextOutput('')
      .setMimeType(ContentService.MimeType.TEXT);
  }
}

function doPost(e) {
  try {
    const text = e.postData.contents;
    const source = e.parameter.source || 'fr';
    const target = e.parameter.target || 'en';
    
    if (!text) {
      return ContentService.createTextOutput('');
    }
    
    const translated = LanguageApp.translate(text, source, target);
    
    return ContentService.createTextOutput(translated)
      .setMimeType(ContentService.MimeType.TEXT);
      
  } catch (error) {
    console.error('Translation error:', error);
    return ContentService.createTextOutput('')
      .setMimeType(ContentService.MimeType.TEXT);
  }
}
