// family fork: whether the names are showing on the photo in the viewer. Off until asked for, so a photo is seen
// as it is: the boxes and names are a view you switch on (Show Names, in the viewer's top bar) and off again.
// The mobile app shows them with its controls, which a tap hides; the web viewer's controls stay up, so the
// names have their own switch here. It stays as set while moving from photo to photo.
class FaceNamesState {
  shown = $state(false);

  toggle() {
    this.shown = !this.shown;
  }
}

export const faceNamesState = new FaceNamesState();
