# OCR
`/api/purchases/ocr` extracts text **only from PDFs that contain text** (or pasted text). **Photos and scanned images are not read**: there is no image OCR service. Details must be typed for photos; the screen says so.
Proposal (needs approval, not selected): add an image OCR provider behind the same endpoint. Stock is never posted from extracted text without the user confirming received quantities.
