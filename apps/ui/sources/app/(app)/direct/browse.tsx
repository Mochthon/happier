import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';

import { DirectSessionsBrowseScreen } from '@/components/sessions/directSessions/browse/DirectSessionsBrowseScreen';

export default React.memo(function DirectSessionsBrowseRoute() {
    const { interaction } = useLocalSearchParams<{ interaction?: string }>();
    return <DirectSessionsBrowseScreen interaction={interaction === 'import' ? 'importSession' : 'openSession'} />;
});
